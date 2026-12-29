import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import type { DemandEvalResult, DemandRecord, GuaranteeRecord, V3State } from '../../mock/types';
import { useV3Store } from '../../mock/store';
import { fmtInt, fmtPercentRaw } from '../../format';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, Modal,
  PageHeader, Pagination, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  StatusTag, evalTightest, freeNodeIdsForLine, grantForDemand, guaranteePeriodLabel,
  guaranteesForDemand, minAllocatable, modelVersionLabel, serviceShort, supplyStatus, todayOf, serviceLabel,
  demandDept, guaranteeDept, grantDept, formatGrantId, TestAlias,
} from './shared';

/* ==================== 表单模型与校验 ==================== */

interface DemandForm {
  name: string;
  dept: string;
  deptIsCustom: boolean;
  modelId: string;
  versionId: string;
  serviceId: string;
  mode: 'guarantee' | 'shared';
  startDate: string;
  endDate: string;
  dailyStart: string;
  dailyEnd: string;
  input: string;
  output: string;
  hitRatePct: string;
  concurrency: string;
  contextLen: string;
  qualityNote: string;
}

const TIME_OPTIONS: string[] = (() => {
  const out: string[] = [];
  for (let h = 0; h < 24; h++) {
    out.push(`${String(h).padStart(2, '0')}:00`);
    out.push(`${String(h).padStart(2, '0')}:30`);
  }
  out.push('24:00');
  return out;
})();

function compatibleServices(state: V3State, modelId: string, versionId: string) {
  return state.services.filter((s) => s.modelId === modelId && s.versionId === versionId);
}

const BASE_DEPTS = ['客服部', '产品部', '办公室'];

function deptOptions(state: V3State): string[] {
  const set = new Set<string>(BASE_DEPTS);
  for (const d of state.demands) { const v = demandDept(state, d); if (v) set.add(v); }
  for (const g of state.grants) { const v = grantDept(state, g); if (v) set.add(v); }
  for (const g of state.guarantees) { const v = guaranteeDept(state, g); if (v) set.add(v); }
  return Array.from(set);
}

function defaultForm(state: V3State): DemandForm {
  const today = todayOf(state);
  const m = state.models[0];
  const v = m?.versions[0];
  const svc = m && v ? compatibleServices(state, m.id, v.id)[0] : undefined;
  return {
    name: '', dept: '', deptIsCustom: false,
    modelId: m?.id || '', versionId: v?.id || '', serviceId: svc?.id || '',
    mode: 'guarantee', startDate: today, endDate: today, dailyStart: '00:00', dailyEnd: '24:00',
    input: '', output: '', hitRatePct: '70', concurrency: '', contextLen: '', qualityNote: '',
  };
}

function demandFromRecord(state: V3State, d: DemandRecord): DemandForm {
  const dept = demandDept(state, d);
  return {
    name: d.name, dept, deptIsCustom: !deptOptions(state).includes(dept), modelId: d.modelId, versionId: d.versionId, serviceId: d.serviceId,
    mode: d.mode, startDate: d.startDate, endDate: d.endDate, dailyStart: d.dailyStart, dailyEnd: d.dailyEnd,
    input: String(d.input), output: String(d.output), hitRatePct: String(d.hitRatePct),
    concurrency: d.concurrency !== undefined ? String(d.concurrency) : '',
    contextLen: d.contextLen !== undefined ? String(d.contextLen) : '',
    qualityNote: d.qualityNote || '',
  };
}

function validateDemandForm(state: V3State, f: DemandForm): { errors: string[]; fieldErrors: Record<string, string>; payload: Record<string, unknown> | null } {
  const fieldErrors: Record<string, string> = {};
  const errors: string[] = [];
  const add = (field: string, msg: string) => { fieldErrors[field] = msg; errors.push(msg); };
  if (!f.name.trim()) add('name', '请填写需求名称');
  if (!f.dept.trim()) add('dept', '请选择或填写需求部门');
  if (!f.modelId || !state.models.some((m) => m.id === f.modelId)) add('modelId', '请选择模型');
  const model = state.models.find((m) => m.id === f.modelId);
  if (!f.versionId || !model?.versions.some((v) => v.id === f.versionId)) add('versionId', '请选择模型版本');
  const svc = state.services.find((s) => s.id === f.serviceId);
  if (!svc) add('serviceId', '请选择模型服务');
  else if (svc.modelId !== f.modelId || svc.versionId !== f.versionId) add('serviceId', `服务 ${svc.callId} 固定模型版本，与所选模型版本不一致`);
  const input = Number(f.input);
  const output = Number(f.output);
  const hit = Number(f.hitRatePct);
  if (!f.input || !Number.isFinite(input) || input <= 0) add('input', '输入保障量须为正数（Token/s）');
  if (!f.output || !Number.isFinite(output) || output <= 0) add('output', '输出保障量须为正数（Token/s）');
  if (!f.hitRatePct || !Number.isFinite(hit) || hit < 0 || hit > 100) add('hitRatePct', '命中率须在 0–100% 之间');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.startDate)) add('startDate', '开始日期格式应为 YYYY-MM-DD');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.endDate)) add('endDate', '结束日期格式应为 YYYY-MM-DD');
  if (f.startDate && f.endDate && f.endDate < f.startDate) add('endDate', '结束日期须不早于开始日期');
  const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
  if (!f.dailyStart || !f.dailyEnd || toMin(f.dailyStart) < 0 || toMin(f.dailyEnd) > 1440 || toMin(f.dailyStart) >= toMin(f.dailyEnd)) {
    add('dailyStart', '每日时段需满足 开始 < 结束 且位于 00:00–24:00');
  }
  if (f.concurrency && (!Number.isFinite(Number(f.concurrency)) || Number(f.concurrency) <= 0)) add('concurrency', '并发须为正整数');
  if (f.contextLen && (!Number.isFinite(Number(f.contextLen)) || Number(f.contextLen) <= 0)) add('contextLen', '上下文长度须为正整数');
  if (errors.length) return { errors, fieldErrors, payload: null };
  return {
    errors,
    fieldErrors,
    payload: {
      name: f.name.trim(), dept: f.dept.trim(), modelId: f.modelId, versionId: f.versionId,
      serviceId: f.serviceId, mode: f.mode, input, output, hitRatePct: hit,
      startDate: f.startDate, endDate: f.endDate, dailyStart: f.dailyStart, dailyEnd: f.dailyEnd,
      concurrency: f.concurrency ? Number(f.concurrency) : undefined,
      contextLen: f.contextLen ? Number(f.contextLen) : undefined,
      qualityNote: f.qualityNote.trim() || undefined,
    },
  };
}

function fillSampleForm(state: V3State, setForm: (f: DemandForm) => void) {
  const ex = state.formExamples.demand as Partial<DemandForm> & { input?: number; output?: number; dept?: string; serviceId?: string };
  const today = todayOf(state);
  const dept = ex.dept || '办公室';
  const demoExact = ex.serviceId === 'S01' && dept === '办公室';
  let modelId = ex.modelId || state.models[0]?.id || '';
  let versionId = ex.versionId || state.models.find((m) => m.id === modelId)?.versions[0]?.id || '';
  if (!state.models.some((m) => m.id === modelId)) {
    modelId = state.models[0]?.id || '';
    versionId = state.models[0]?.versions[0]?.id || '';
  }
  let svc = state.services.find((s) => s.id === ex.serviceId && s.modelId === modelId && s.versionId === versionId);
  if (!svc && ex.serviceId) svc = state.services.find((s) => s.id === ex.serviceId);
  if (svc) { modelId = svc.modelId; versionId = svc.versionId; }
  if (!svc) svc = state.services.find((s) => s.modelId === modelId && s.versionId === versionId) || state.services[0];
  if (svc) { modelId = svc.modelId; versionId = svc.versionId; }
  setForm({
    name: demoExact ? `${dept} S01 时段保障` : (ex.name || '样例需求'),
    dept,
    deptIsCustom: !deptOptions(state).includes(dept),
    modelId, versionId, serviceId: svc?.id || '',
    mode: 'guarantee',
    startDate: today, endDate: today, dailyStart: '09:00', dailyEnd: '18:00',
    input: String(ex.input ?? 120000), output: String(ex.output ?? 24000), hitRatePct: String(ex.hitRatePct ?? 70),
    concurrency: '', contextLen: '', qualityNote: '',
  });
}

function DemandFields({
  state, form, setForm, fieldErrors, disabled, idPrefix = 'demand',
}: {
  state: V3State; form: DemandForm; setForm: React.Dispatch<React.SetStateAction<DemandForm>>;
  fieldErrors?: Record<string, string>; disabled?: boolean; idPrefix?: string;
}) {
  const services = compatibleServices(state, form.modelId, form.versionId);
  const model = state.models.find((m) => m.id === form.modelId);
  const versions = model?.versions || [];
  const err = (k: string) => fieldErrors?.[k] ? <span className="v3-error-text" data-testid={`${idPrefix}-err-${k}`}>{fieldErrors[k]}</span> : null;
  const set = (patch: Partial<DemandForm>) => setForm((prev) => ({ ...prev, ...patch }));
  const depts = deptOptions(state);
  const deptSelectValue = form.deptIsCustom ? '__custom__' : (depts.includes(form.dept) ? form.dept : (form.dept ? '__custom__' : ''));
  const showDeptCustom = form.deptIsCustom || deptSelectValue === '__custom__';

  const onModel = (modelId: string) => {
    const m = state.models.find((x) => x.id === modelId);
    const versionId = m?.versions[0]?.id || '';
    const svc = compatibleServices(state, modelId, versionId)[0];
    set({ modelId, versionId, serviceId: svc?.id || '' });
  };
  const onVersion = (versionId: string) => {
    const comp = compatibleServices(state, form.modelId, versionId);
    set({ versionId, serviceId: comp.some((s) => s.id === form.serviceId) ? form.serviceId : (comp[0]?.id || '') });
  };

  return (
    <div className="v3-form-grid">
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-name`}>需求名称<span className="req">*</span></label>
        <input id={`${idPrefix}-name`} className="v3-input" data-testid={`${idPrefix}-name`} value={form.name} disabled={disabled}
          placeholder="如：办公室 S01 时段保障" onChange={(e) => set({ name: e.target.value })} />
        {err('name')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-dept`}>部门<span className="req">*</span></label>
        <select
          id={`${idPrefix}-dept`}
          className="v3-select"
          data-testid={`${idPrefix}-dept`}
          value={deptSelectValue}
          disabled={disabled}
          onChange={(e) => {
            const v = e.target.value;
            if (v === '__custom__') set({ deptIsCustom: true, dept: '' });
            else set({ deptIsCustom: false, dept: v });
          }}
        >
          <option value="">请选择部门</option>
          {depts.map((d) => <option key={d} value={d}>{d}</option>)}
          <option value="__custom__">自定义部门…</option>
        </select>
        {showDeptCustom && (
          <input
            id={`${idPrefix}-dept-custom`}
            className="v3-input"
            style={{ marginTop: 6 }}
            data-testid={`${idPrefix}-dept-custom`}
            value={form.dept}
            disabled={disabled}
            placeholder="输入自定义部门名称"
            onChange={(e) => set({ dept: e.target.value, deptIsCustom: true })}
          />
        )}
        {err('dept')}
      </div>
      <div className="v3-field">
        <label className="v3-label">模式<span className="req">*</span></label>
        <select className="v3-select" data-testid={`${idPrefix}-mode`} value={form.mode} disabled={disabled} onChange={(e) => set({ mode: e.target.value as 'guarantee' | 'shared' })}>
          <option value="guarantee">保障模式（开通后写入时段保障）</option>
          <option value="shared">共享模式（不写保障，仅用共享余量）</option>
        </select>
        <span className="v3-help">{form.mode === 'guarantee' ? '开通时复用部门已有授权，只锁定一次并写入一份保障；缺口时拒绝开通。' : '共享需求不占用/锁定资源，也不写入保障记录。'}</span>
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-model`}>模型<span className="req">*</span></label>
        <select id={`${idPrefix}-model`} className="v3-select" data-testid={`${idPrefix}-model`} value={form.modelId} disabled={disabled} onChange={(e) => onModel(e.target.value)}>
          <option value="">请选择模型</option>
          {state.models.map((m) => <option key={m.id} value={m.id}>{m.name}（{m.id}）</option>)}
        </select>
        {err('modelId')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-version`}>模型版本<span className="req">*</span></label>
        <select id={`${idPrefix}-version`} className="v3-select" data-testid={`${idPrefix}-version`} value={form.versionId} disabled={disabled} onChange={(e) => onVersion(e.target.value)}>
          <option value="">请选择版本</option>
          {versions.map((v) => <option key={v.id} value={v.id}>{v.version}（{v.status === 'valid' ? '可用' : v.status}）</option>)}
        </select>
        {err('versionId')}
      </div>
      <div className="v3-field full">
        <label className="v3-label" htmlFor={`${idPrefix}-service`}>模型服务<span className="req">*</span></label>
        <select id={`${idPrefix}-service`} className="v3-select" data-testid={`${idPrefix}-service`} value={form.serviceId} disabled={disabled} onChange={(e) => set({ serviceId: e.target.value })}>
          {services.length === 0 && <option value="">该模型版本暂无兼容模型服务</option>}
          {services.map((s) => <option key={s.id} value={s.id}>{s.displayName}（{s.id} / {s.callId}）· {s.status === 'enabled' ? '已启用' : s.status === 'disabled' ? '已停用' : '草稿'}</option>)}
        </select>
        {err('serviceId')}
        {services.length === 0 && <span className="v3-help">请先在 P12 模型服务创建并发布固定该模型版本的服务。</span>}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-start`}>保障开始日期<span className="req">*</span></label>
        <input id={`${idPrefix}-start`} type="date" className="v3-input" data-testid={`${idPrefix}-start-date`} value={form.startDate} disabled={disabled} onChange={(e) => set({ startDate: e.target.value })} />
        {err('startDate')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-end`}>保障结束日期<span className="req">*</span></label>
        <input id={`${idPrefix}-end`} type="date" className="v3-input" data-testid={`${idPrefix}-end-date`} value={form.endDate} disabled={disabled} onChange={(e) => set({ endDate: e.target.value })} />
        {err('endDate')}
      </div>
      <div className="v3-field">
        <label className="v3-label">每日时段开始<span className="req">*</span></label>
        <select className="v3-select" data-testid={`${idPrefix}-daily-start`} value={form.dailyStart} disabled={disabled} onChange={(e) => set({ dailyStart: e.target.value })}>
          {TIME_OPTIONS.filter((t) => t !== '24:00').map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
      <div className="v3-field">
        <label className="v3-label">每日时段结束<span className="req">*</span></label>
        <select className="v3-select" data-testid={`${idPrefix}-daily-end`} value={form.dailyEnd} disabled={disabled} onChange={(e) => set({ dailyEnd: e.target.value })}>
          {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        {err('dailyStart')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-input`}>输入保障量（Token/s）<span className="req">*</span></label>
        <input id={`${idPrefix}-input`} type="number" min={1} className="v3-input" data-testid={`${idPrefix}-input`} value={form.input} disabled={disabled} onChange={(e) => set({ input: e.target.value })} />
        {err('input')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-output`}>输出保障量（Token/s）<span className="req">*</span></label>
        <input id={`${idPrefix}-output`} type="number" min={1} className="v3-input" data-testid={`${idPrefix}-output`} value={form.output} disabled={disabled} onChange={(e) => set({ output: e.target.value })} />
        {err('output')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-hit`}>预计命中率（%）<span className="req">*</span></label>
        <input id={`${idPrefix}-hit`} type="number" min={0} max={100} className="v3-input" data-testid={`${idPrefix}-hit`} value={form.hitRatePct} disabled={disabled} onChange={(e) => set({ hitRatePct: e.target.value })} />
        {err('hitRatePct')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-conc`}>最大并发（可选）</label>
        <input id={`${idPrefix}-conc`} type="number" min={1} className="v3-input" data-testid={`${idPrefix}-concurrency`} value={form.concurrency} disabled={disabled} placeholder="如 64" onChange={(e) => set({ concurrency: e.target.value })} />
        {err('concurrency')}
      </div>
      <div className="v3-field">
        <label className="v3-label" htmlFor={`${idPrefix}-ctx`}>最大上下文（可选）</label>
        <input id={`${idPrefix}-ctx`} type="number" min={1} className="v3-input" data-testid={`${idPrefix}-context`} value={form.contextLen} disabled={disabled} placeholder="如 32768" onChange={(e) => set({ contextLen: e.target.value })} />
        {err('contextLen')}
      </div>
      <div className="v3-field full">
        <label className="v3-label" htmlFor={`${idPrefix}-quality`}>质量要求（可选）</label>
        <input id={`${idPrefix}-quality`} className="v3-input" data-testid={`${idPrefix}-quality`} value={form.qualityNote} disabled={disabled} placeholder="如：沿用 QA-01 基线，质量结论通过" onChange={(e) => set({ qualityNote: e.target.value })} />
      </div>
    </div>
  );
}

/* ==================== 逐窗评估表 ==================== */

function EvalWindowsTable({ evalResult, input, output, compact }: { evalResult: DemandEvalResult; input: number; output: number; compact?: boolean }) {
  const tight = evalTightest(evalResult, input, output).win;
  return (
    <div className="v3-table-wrap">
      <table className="v3-table" data-testid={compact ? 'demand-eval-windows-compact' : 'demand-eval-windows'}>
        <thead>
          <tr>
            <th>窗口</th>
            <th className="num">可用 C 输入/输出</th>
            <th className="num">已保障 L 输入/输出</th>
            <th className="num">剩余 S 输入/输出</th>
            <th className="num">缺口 G 输入/输出</th>
            <th>瓶颈</th>
          </tr>
        </thead>
        <tbody>
          {evalResult.windows.map((w, i) => {
            const isTight = tight && tight.date === w.date && tight.start === w.start && tight.end === w.end;
            const hasGap = w.gapInput > 0 || w.gapOutput > 0;
            return (
              <tr key={`${w.date}-${w.start}-${w.end}-${i}`} data-tight={isTight ? '1' : undefined} style={isTight ? { background: hasGap ? '#fff7f6' : '#f7faff' } : undefined}>
                <td>
                  <div className="v3-strong">{w.date} {w.start}–{w.end}</div>
                  {isTight && <Tag tone={hasGap ? 'err' : 'info'}>最紧窗口</Tag>}
                </td>
                <td className="num">{fmtInt(w.cInput)} / {fmtInt(w.cOutput)}</td>
                <td className="num">{fmtInt(w.lOtherInput)} / {fmtInt(w.lOtherOutput)}</td>
                <td className="num">{fmtInt(w.sInput)} / {fmtInt(w.sOutput)}</td>
                <td className="num" style={{ color: hasGap ? 'var(--v3-red)' : undefined, fontWeight: hasGap ? 600 : undefined }}>{fmtInt(w.gapInput)} / {fmtInt(w.gapOutput)}</td>
                <td>{w.bottleneck === 'both' ? '输入+输出' : w.bottleneck === 'input' ? '输入' : w.bottleneck === 'output' ? '输出' : <span className="v3-muted">无</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ==================== 页面 ==================== */

export default function ProductionDemandPage({ navigate, notify, query }: PageProps) {
  const { state, actions, selectors, tx } = useV3Store();

  // 筛选
  const [deptFilter, setDeptFilter] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  // 新建
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<DemandForm>(() => defaultForm(state));
  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  const [createError, setCreateError] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const createBusyRef = useRef(false);
  const lastCreateRef = useRef<{ sig: string; id: string } | null>(null);

  // 详情
  const [detailId, setDetailId] = useState<string | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const busyRef = useRef(false);

  // 开通确认
  const [activateTarget, setActivateTarget] = useState<string | null>(null);
  const [activateBusy, setActivateBusy] = useState(false);
  const [activateError, setActivateError] = useState('');
  const [endTarget, setEndTarget] = useState<string | null>(null);
  const [endBusy, setEndBusy] = useState(false);
  const [endError, setEndError] = useState('');

  // 变更在线需求
  const [changeGuaranteeId, setChangeGuaranteeId] = useState<string | null>(null);
  const [changeForm, setChangeForm] = useState<DemandForm>(() => defaultForm(state));
  const [changeBaseVersion, setChangeBaseVersion] = useState<number>(1);
  const [changeErrors, setChangeErrors] = useState<Record<string, string>>({});
  const [changeError, setChangeError] = useState('');
  const [changeBusy, setChangeBusy] = useState(false);
  const changeBusyRef = useRef(false);

  const today = todayOf(state);

  // 深链参数
  const qstr = query.toString();
  const lastQ = useRef('');
  useEffect(() => {
    if (lastQ.current === qstr) return;
    lastQ.current = qstr;
    const id = query.get('demand');
    if (id && state.demands.some((d) => d.id === id)) setDetailId(id);
    if (query.get('create') === '1') openCreate();
    const cg = query.get('change');
    if (cg) {
      const g = state.guarantees.find((x) => x.id === cg);
      if (g?.demandId) {
        const d = state.demands.find((x) => x.id === g.demandId);
        if (d) openChange(g, d);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qstr]);

  const detailDemand = detailId ? state.demands.find((d) => d.id === detailId) || null : null;
  const changeGuarantee = changeGuaranteeId ? state.guarantees.find((g) => g.id === changeGuaranteeId) || null : null;
  const changeDemandRecord = changeGuarantee?.demandId ? state.demands.find((d) => d.id === changeGuarantee.demandId) || null : null;
  const activateDemand = activateTarget ? state.demands.find((d) => d.id === activateTarget) || null : null;
  const endDemandTarget = endTarget ? state.demands.find((d) => d.id === endTarget) || null : null;

  function openCreate() {
    setCreateForm(defaultForm(state));
    setCreateErrors({});
    setCreateError('');
    lastCreateRef.current = null;
    setCreateOpen(true);
  }

  function openChange(g: GuaranteeRecord, d: DemandRecord) {
    setChangeGuaranteeId(g.id);
    setChangeForm(demandFromRecord(state, d));
    setChangeBaseVersion(d.version);
    setChangeErrors({});
    setChangeError('');
    setChangeBusy(false);
  }

  function openDetail(id: string) {
    setDetailId(id);
  }

  // 筛选列表
  const depts = useMemo(() => Array.from(new Set(state.demands.map((d) => demandDept(state, d)).filter(Boolean))), [state]);
  const filtered = useMemo(() => {
    return state.demands.filter((d) => {
      if (deptFilter && demandDept(state, d) !== deptFilter) return false;
      if (modelFilter && d.modelId !== modelFilter) return false;
      if (dateFilter && !(d.startDate <= dateFilter && dateFilter <= d.endDate)) return false;
      if (statusFilter && d.status !== statusFilter) return false;
      return true;
    }).slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
  }, [state, deptFilter, modelFilter, dateFilter, statusFilter]);
  const pageSize = 8;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageItems = filtered.slice((Math.min(page, totalPages) - 1) * pageSize, Math.min(page, totalPages) * pageSize);

  // 供应链告警
  const pendingServices = useMemo(() => state.services.map((s) => ({ svc: s, st: supplyStatus(state, s.id) })).filter((x) => x.st.pendingConfirm), [state]);

  // 底座 seq 未按既有对象同步（ops 种子 line/guarantee seq=0），创建新对象前通过 tx 对齐序号，避免生成与既有 G-01 / L01 重复的编号
  const bumpSeqFor = (key: 'demand' | 'guarantee' | 'line', prefix: string, existingIds: string[]) => {
    const max = existingIds.reduce((m, id) => {
      const n = parseInt(id.replace(prefix, ''), 10);
      return Number.isFinite(n) ? Math.max(m, n) : m;
    }, 0);
    if ((state.seq[key] || 0) < max) {
      tx((draft) => { if ((draft.seq[key] || 0) < max) draft.seq[key] = max; }, {});
    }
  };

  // 新建提交
  const submitCreate = () => {
    if (createBusyRef.current) return;
    const v = validateDemandForm(state, createForm);
    setCreateErrors(v.fieldErrors);
    if (!v.payload) {
      setCreateError(v.errors[0] || '请检查表单');
      notify(v.errors[0] || '请检查表单', 'err');
      return;
    }
    const sig = JSON.stringify(v.payload);
    if (lastCreateRef.current && lastCreateRef.current.sig === sig) {
      const id = lastCreateRef.current.id;
      setCreateOpen(false);
      setCreateError('');
      openDetail(id);
      notify(`重复提交沿用同一需求号 ${id}（幂等，未重复创建）`, 'ok');
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    setCreateError('');
    bumpSeqFor('demand', 'D-', state.demands.map((d) => d.id));
    const res = actions.createDemand(v.payload);
    createBusyRef.current = false;
    setCreateBusy(false);
    if (!res.ok) {
      setCreateError(res.error || '创建需求失败');
      notify(res.error || '创建需求失败', 'err');
      return;
    }
    const d = res.data as DemandRecord;
    lastCreateRef.current = { sig, id: d.id };
    setCreateOpen(false);
    openDetail(d.id);
    notify(`已创建生产需求 ${d.id}（${d.name}），下一步：评估产能 → 去扩产 / 开通保障`, 'ok');
  };

  const runEvaluate = (demandId: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setEvalBusy(true);
    const res = actions.evaluateDemand({ demandId });
    busyRef.current = false;
    setEvalBusy(false);
    if (!res.ok) {
      notify(res.error || '评估失败', 'err');
      return;
    }
    const data = res.data as DemandEvalResult & { demand: DemandRecord };
    notify(
      `评估完成（只读，不占用资源）：${data.summary}`,
      data.feasible ? 'ok' : 'warn',
    );
  };

  const goExpand = (d: DemandRecord) => {
    const svc = state.services.find((s) => s.id === d.serviceId);
    const lines = (svc?.lineIds || []).map((id) => state.lines.find((l) => l.id === id)).filter(Boolean) as NonNullable<ReturnType<typeof state.lines.find>>[];
    const target = lines.find((l) => l.status === 'running' && freeNodeIdsForLine(state, l).length > 0)
      || lines.find((l) => l.id === 'L02')
      || lines[0];
    const qs = new URLSearchParams();
    if (target) { qs.set('expand', target.id); qs.set('scale', '1'); }
    qs.set('service', d.serviceId);
    qs.set('model', d.modelId);
    qs.set('demand', d.id);
    navigate(`/production-line/lines?${qs.toString()}`);
  };

  const doActivate = () => {
    if (!activateTarget || activateBusy) return;
    setActivateBusy(true);
    setActivateError('');
    bumpSeqFor('guarantee', 'G-', state.guarantees.map((g) => g.id));
    const res = actions.activateDemand({ demandId: activateTarget });
    setActivateBusy(false);
    if (!res.ok) {
      setActivateError(res.error || '开通失败');
      notify(res.error || '开通失败', 'err');
      return;
    }
    const data = res.data as { demand: DemandRecord; guarantee: GuaranteeRecord; idempotent?: boolean };
    setActivateTarget(null);
    notify(
      data.idempotent
        ? `需求 ${data.demand.id} 已开通（幂等：未重复写入保障，仍为 ${data.guarantee.id}）`
        : `已开通需求 ${data.demand.id}：锁定一次并写入保障 ${data.guarantee.id}（部门 ${demandDept(state, data.demand)}，${fmtInt(data.guarantee.input)} / ${fmtInt(data.guarantee.output)}，每日 ${data.guarantee.dailyStart}–${data.guarantee.dailyEnd}）；部门原授权保留供窗口外使用`,
      'ok',
    );
  };

  const doEnd = () => {
    if (!endTarget || endBusy) return;
    setEndBusy(true);
    setEndError('');
    const res = actions.endDemand({ demandId: endTarget });
    setEndBusy(false);
    if (!res.ok) {
      setEndError(res.error || '结束失败');
      notify(res.error || '结束失败', 'err');
      return;
    }
    const data = res.data as { demand: DemandRecord; releasedGuaranteeId: string | null };
    setEndTarget(null);
    notify(
      data.releasedGuaranteeId
        ? `已结束需求 ${data.demand.id}，释放保障 ${data.releasedGuaranteeId}；部门原共享授权保留`
        : `已结束需求 ${data.demand.id}`,
      'ok',
    );
  };

  // 变更预览（实时）
  const changeValidation = changeDemandRecord ? validateDemandForm(state, changeForm) : null;
  const changePatch = changeValidation?.payload || null;
  const changePreviewRes: { ok: boolean; error?: string; data?: { evalResult: DemandEvalResult; before: DemandRecord } } | null = changeDemandRecord && changePatch
    ? (selectors.previewDemandChange(state, changeDemandRecord.id, changePatch as never) as unknown as { ok: boolean; error?: string; data?: { evalResult: DemandEvalResult; before: DemandRecord } })
    : null;
  const changePreviewEval: DemandEvalResult | null = changePreviewRes?.ok && changePreviewRes.data ? changePreviewRes.data.evalResult : null;
  const changePreviewError = changePreviewRes && !changePreviewRes.ok ? (changePreviewRes.error || '') : '';
  const beforeEval = changeDemandRecord ? selectors.evaluateDemandRecord(state, changeDemandRecord) : null;

  const submitChange = () => {
    if (!changeDemandRecord || !changeGuarantee || !changeValidation || !changePatch || changeBusyRef.current) return;
    setChangeErrors(changeValidation.fieldErrors);
    if (!changePatch) {
      setChangeError(changeValidation.errors[0] || '请检查表单');
      notify(changeValidation.errors[0] || '请检查表单', 'err');
      return;
    }
    if (changePreviewError) {
      setChangeError(changePreviewError);
      notify(changePreviewError, 'err');
      return;
    }
    changeBusyRef.current = true;
    setChangeBusy(true);
    setChangeError('');
    const res = actions.changeDemand({
      demandId: changeDemandRecord.id, patch: changePatch, expectedVersion: changeBaseVersion, commit: true,
    });
    changeBusyRef.current = false;
    setChangeBusy(false);
    if (!res.ok) {
      setChangeError(res.error || '变更失败，原保障已保留');
      notify(`${res.error || '变更失败'}（原保障 ${changeGuarantee.id} 已保留，草稿已保留）`, 'err');
      return;
    }
    const d = res.data.demand as DemandRecord;
    const g = state.guarantees.find((x) => x.id === changeGuarantee.id) || changeGuarantee;
    setChangeGuaranteeId(null);
    notify(`变更已整体生效：需求 ${d.id} → v${d.version}，保障 ${g.id} 已更新为 ${fmtInt(g.input)} / ${fmtInt(g.output)}（每日 ${g.dailyStart}–${g.dailyEnd}）`, 'ok');
  };

  const statusOptions = Array.from(new Set(state.demands.map((d) => d.status)));

  return (
    <div className="v3-page" data-testid="page-P09">
      <PageHeader
        title="生产需求"
        subtitle={(
          <span>
            P09 · 按部门/模型/日期/状态查询；评估为只读演算，不占用资源；开通锁定一次写入保障；变更失败保留原保障 · 当前模拟时间 {state.clock.replace('T', ' ').replace('+08:00', '')}（Asia/Shanghai）
          </span>
        )}
        actions={(
          <>
            <button className="v3-btn ghost" onClick={() => navigate('/capacity/ledger')} data-testid="btn-go-ledger">查看产能台账</button>
            <TestAlias aliasTestId="btn-new-demand">
              <button className="v3-btn primary" onClick={openCreate} data-testid="btn-create-demand"><Icon name="plus" size={16} />新建需求</button>
            </TestAlias>
          </>
        )}
      />

      {pendingServices.length > 0 && (
        <AlertBar tone="warn">
          <strong>共享上限/基线待确认，暂停新增保障：</strong>
          {pendingServices.map((x) => `${x.svc.id} ${x.svc.callId}：${x.st.reasons.join('；')}`).join(' ｜ ')}。请先补录并发布 QA 基线后再开通新保障。
        </AlertBar>
      )}

      <div className="v3-card" style={{ marginTop: 14 }}>
        <div className="v3-card-b">
          <FilterBar
            actions={<button className="v3-btn ghost sm" onClick={() => { setDeptFilter(''); setModelFilter(''); setDateFilter(''); setStatusFilter(''); setPage(1); }}>清除筛选</button>}
          >
            <select className="v3-select" aria-label="按部门筛选" data-testid="filter-demand-dept" value={deptFilter} onChange={(e) => { setDeptFilter(e.target.value); setPage(1); }}>
              <option value="">全部部门</option>
              {depts.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <select className="v3-select" aria-label="按模型筛选" data-testid="filter-demand-model" value={modelFilter} onChange={(e) => { setModelFilter(e.target.value); setPage(1); }}>
              <option value="">全部模型</option>
              {state.models.map((m) => <option key={m.id} value={m.id}>{m.name}（{m.id}）</option>)}
            </select>
            <input type="date" className="v3-input" aria-label="按日期筛选" data-testid="filter-demand-date" value={dateFilter} onChange={(e) => { setDateFilter(e.target.value); setPage(1); }} />
            <select className="v3-select" aria-label="按状态筛选" data-testid="filter-demand-status" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
              <option value="">全部状态</option>
              {statusOptions.map((s) => <option key={s} value={s}>{({ draft: '草稿', pending_eval: '待评估', gap: '有缺口', deliverable: '可交付', pending_activation: '待开通', active: '已开通', ended: '已结束' } as Record<string, string>)[s] || s}</option>)}
            </select>
          </FilterBar>

          {state.demands.length === 0 ? (
            <EmptyState
              icon="clipboard"
              title="还没有生产需求"
              desc={<span>录入在线推理需求后先做只读评估，定位最紧窗口与缺口；再决定去扩产或开通时段保障。<br />也可以从演示样例一键填入演示二需求（办公室 · S01 · 今日 09:00–18:00 · 120,000 / 24,000）。</span>}
              action={<button className="v3-btn primary" onClick={openCreate}><Icon name="plus" size={16} />新建需求</button>}
            />
          ) : filtered.length === 0 ? (
            <EmptyState icon="search" title="没有符合筛选条件的需求" desc="调整部门、模型、日期或状态筛选，或清除条件查看全部需求。" action={<button className="v3-btn ghost" onClick={() => { setDeptFilter(''); setModelFilter(''); setDateFilter(''); setStatusFilter(''); setPage(1); }}>清除筛选</button>} />
          ) : (
            <>
              <div className="v3-table-wrap">
                <table className="v3-table" data-testid="demand-table">
                  <thead>
                    <tr>
                      <th>需求</th>
                      <th>模型 / 服务</th>
                      <th className="num">需求量 输入/输出（Token/s）</th>
                      <th>模式</th>
                      <th>保障时段</th>
                      <th className="num">缺口 输入/输出</th>
                      <th>逐窗评估摘要</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((d) => {
                      const tight = evalTightest(d.evalResult, d.input, d.output);
                      const gap = d.evalResult ? `${fmtInt(d.evalResult.gapInput)} / ${fmtInt(d.evalResult.gapOutput)}` : '—';
                      const grants = guaranteesForDemand(state, d.id);
                      const hasGap = !!d.evalResult && (d.evalResult.gapInput > 0 || d.evalResult.gapOutput > 0);
                      return (
                        <tr key={d.id} data-testid={`demand-row-${d.id}`}>
                          <td>
                            <button
                              className="v3-link v3-strong"
                              style={{ textAlign: 'left' }}
                              data-testid="demand-row"
                              onClick={() => openDetail(d.id)}
                            >{d.name}</button>
                            <div className="v3-muted v3-small">{d.id} · 部门 {demandDept(state, d)}</div>
                          </td>
                          <td>
                            <div>{modelVersionLabel(state, d.modelId, d.versionId)}</div>
                            <div className="v3-muted v3-small">{serviceShort(state, d.serviceId)}</div>
                          </td>
                          <td className="num">{fmtInt(d.input)} / {fmtInt(d.output)}<div className="v3-muted v3-small">命中率 {fmtPercentRaw(d.hitRatePct)}</div></td>
                          <td><Tag tone={d.mode === 'guarantee' ? 'info' : 'ghost'}>{d.mode === 'guarantee' ? '保障' : '共享'}</Tag></td>
                          <td>
                            <div>{d.startDate} 至 {d.endDate}</div>
                            <div className="v3-muted v3-small">每日 {d.dailyStart}–{d.dailyEnd}</div>
                          </td>
                          <td className="num" style={{ color: hasGap ? 'var(--v3-red)' : undefined, fontWeight: hasGap ? 600 : undefined }}>{gap}</td>
                          <td style={{ maxWidth: 260 }}>
                            {d.evalResult ? (
                              <>
                                <div className="v3-small">{d.evalResult.summary}</div>
                                {tight.win && <div className="v3-muted v3-small">最紧 {tight.win.date} {tight.win.start}–{tight.win.end} · {tight.reason}</div>}
                              </>
                            ) : <span className="v3-muted">尚未评估</span>}
                          </td>
                          <td>
                            <StatusTag status={d.status} label={({ draft: '草稿', pending_eval: '待评估', gap: '有缺口', deliverable: '可交付', pending_activation: '待开通', active: '已开通/生效', ended: '已结束' } as Record<string, string>)[d.status] || d.status} />
                            {d.guaranteeId && <div className="v3-muted v3-small">保障 {d.guaranteeId}</div>}
                            {d.status === 'active' && <div className="v3-muted v3-small">共享授权保留</div>}
                          </td>
                          <td>
                            <div className="v3-row-actions">
                              <button className="v3-btn ghost sm" onClick={() => openDetail(d.id)} data-testid={`btn-demand-detail-${d.id}`}>详情</button>
                              <TestAlias aliasTestId="btn-evaluate-demand">
                                <LoadingButton className="v3-btn ghost sm" busy={evalBusy && detailId === d.id} onClick={() => runEvaluate(d.id)} data-testid={`btn-evaluate-${d.id}`}>评估</LoadingButton>
                              </TestAlias>
                              <button className="v3-btn ghost sm" onClick={() => goExpand(d)} data-testid={`btn-expand-${d.id}`}>去扩产</button>
                              {d.mode === 'guarantee' && d.status !== 'active' && d.status !== 'ended' && (
                                <TestAlias aliasTestId="btn-activate-demand">
                                  <button className="v3-btn primary sm" onClick={() => { setActivateError(''); setActivateTarget(d.id); }} data-testid={`btn-activate-${d.id}`}>开通</button>
                                </TestAlias>
                              )}
                              {d.guaranteeId && grants.length >= 0 && d.status !== 'ended' && (
                                <TestAlias aliasTestId="btn-change-demand">
                                  <button className="v3-btn ghost sm" onClick={() => { const g = grants.find((x) => x.id === d.guaranteeId); if (g) openChange(g, d); }} data-testid={`btn-change-${d.id}`}>变更</button>
                                </TestAlias>
                              )}
                              {d.status !== 'ended' && (d.guaranteeId || d.status === 'active') && (
                                <TestAlias aliasTestId="btn-end-demand">
                                  <button className="v3-btn ghost sm" onClick={() => { setEndError(''); setEndTarget(d.id); }} data-testid={`btn-end-${d.id}`}>结束</button>
                                </TestAlias>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination page={Math.min(page, totalPages)} totalPages={totalPages} total={filtered.length} onChange={setPage} />
            </>
          )}
        </div>
      </div>

      {/* 新建需求 */}
      <Modal
        open={createOpen}
        title="新建生产需求"
        onClose={() => { if (!createBusy) setCreateOpen(false); }}
        width={760}
        testId="create-demand-modal"
        footer={(
          <>
            <button className="v3-btn ghost" data-testid="btn-fill-demand-sample" onClick={() => {
              fillSampleForm(state, setCreateForm);
              setCreateErrors({});
              setCreateError('');
              notify('已填入演示二样例：办公室 · S01 · 今日 09:00–18:00 · 输入 120,000 / 命中 70% / 输出 24,000', 'ok');
            }}>一键填入样例</button>
            <button className="v3-btn ghost" onClick={() => setCreateOpen(false)} disabled={createBusy}>取消</button>
            <LoadingButton busy={createBusy} onClick={submitCreate} data-testid="btn-submit-demand">创建需求</LoadingButton>
          </>
        )}
      >
        {createError && <AlertBar tone="err">{createError}</AlertBar>}
        <div className="v3-help" style={{ marginBottom: 10 }}>
          新建需求只创建需求记录并进入待评估；评估为只读演算，不占用资源。重复点击/重复提交将沿用同一需求号，开通操作在评估后单独确认。
        </div>
        <DemandFields state={state} form={createForm} setForm={setCreateForm} fieldErrors={createErrors} disabled={createBusy} idPrefix="create" />
      </Modal>

      {/* 需求详情 */}
      <Drawer
        open={!!detailDemand}
        title={detailDemand ? <span>{detailDemand.name} <StatusTag status={detailDemand.status} label={({ draft: '草稿', pending_eval: '待评估', gap: '有缺口', deliverable: '可交付', pending_activation: '待开通', active: '已开通/生效', ended: '已结束' } as Record<string, string>)[detailDemand.status] || detailDemand.status} /></span> : '需求详情'}
        subtitle={detailDemand ? `${detailDemand.id} · v${detailDemand.version} · 部门 ${demandDept(state, detailDemand)} · ${serviceLabel(state, detailDemand.serviceId)}` : undefined}
        onClose={() => setDetailId(null)}
        width={760}
        testId="demand-detail-drawer"
        footer={detailDemand && (
          <>
            <button className="v3-btn ghost" onClick={() => goExpand(detailDemand)} data-testid="btn-detail-expand">去扩产</button>
            {detailDemand.mode === 'guarantee' && detailDemand.status !== 'active' && detailDemand.status !== 'ended' && (
              <button className="v3-btn primary" onClick={() => { setActivateError(''); setActivateTarget(detailDemand.id); }} data-testid="btn-detail-activate">开通</button>
            )}
            {detailDemand.status !== 'ended' && (detailDemand.guaranteeId || detailDemand.status === 'active') && (
              <button className="v3-btn ghost" onClick={() => { setEndError(''); setEndTarget(detailDemand.id); }} data-testid="btn-detail-end">结束</button>
            )}
            {detailDemand.status !== 'ended' && (
              <LoadingButton busy={evalBusy} className="v3-btn primary" onClick={() => runEvaluate(detailDemand.id)} data-testid="btn-detail-evaluate">评估产能</LoadingButton>
            )}
          </>
        )}
      >
        {detailDemand && <DemandDetailContent
          state={state}
          demand={detailDemand}
          navigate={navigate}
          onEvaluate={() => runEvaluate(detailDemand.id)}
          evalBusy={evalBusy}
          onActivate={() => { setActivateError(''); setActivateTarget(detailDemand.id); }}
          onEnd={() => { setEndError(''); setEndTarget(detailDemand.id); }}
          onExpand={() => goExpand(detailDemand)}
          onOpenChange={(g) => openChange(g, detailDemand)}
        />}
      </Drawer>

      {/* 开通确认 */}
      <ConfirmDialog
        open={!!activateDemand}
        title="确认开通保障"
        confirmLabel={activateBusy ? '提交中…' : '确认开通（锁定一次）'}
        cancelLabel="取消"
        busy={activateBusy}
        tone="brand"
        onCancel={() => { if (!activateBusy) { setActivateTarget(null); setActivateError(''); } }}
        onConfirm={doActivate}
        testId="confirm-activate-demand"
        confirmTestId="btn-confirm-activate"
      >
        {activateDemand && (() => {
          const dept = demandDept(state, activateDemand);
          const grant = grantForDemand(state, dept, activateDemand.serviceId);
          const evalNow = activateDemand.evalResult || selectors.evaluateDemandRecord(state, activateDemand);
          const gap = !evalNow.feasible;
          return (
            <>
              {activateError && <AlertBar tone="err">{activateError}</AlertBar>}
              {gap && (
                <AlertBar tone="warn">
                  当前评估仍存在缺口 {fmtInt(evalNow.gapInput)} / {fmtInt(evalNow.gapOutput)} Token/s；底座将拒绝开通并保持原授权与保障不变。请先扩产或调整需求后重新评估。
                </AlertBar>
              )}
              {!grant && (
                <AlertBar tone="warn">
                  部门尚未授权该服务，开通会被拒绝（NO_GRANT）；请先前往 <button className="v3-link" onClick={() => navigate('/services/bindings')}>模型服务 P12</button> 为部门完成授权。
                </AlertBar>
              )}
              <KeyValue
                items={[
                  { label: '影响对象', value: `${activateDemand.id} ${activateDemand.name} · 部门 ${dept}` },
                  { label: '模型服务', value: serviceLabel(state, activateDemand.serviceId) },
                  { label: '资源锁定', value: `${fmtInt(activateDemand.input)} / ${fmtInt(activateDemand.output)} Token/s（每日 ${activateDemand.dailyStart}–${activateDemand.dailyEnd}，${activateDemand.startDate} 至 ${activateDemand.endDate}）` },
                  { label: '复用授权', value: grant ? `${formatGrantId(state, grant.id, dept)}（${grant.mode === 'shared' ? '共享模式' : '保障模式'}）` : '无有效授权' },
                  { label: '保障变化', value: activateDemand.guaranteeId ? `已关联 ${activateDemand.guaranteeId}（幂等不重复写）` : '新写 1 份时段保障；只锁定一次' },
                  { label: '窗口外使用', value: `保留部门原共享模式授权供窗口外使用` },
                ]}
              />
              <AlertBar tone="info">
                开通动作只写入一份保障记录并复用部门原有授权；重复提交幂等返回同一保障。评估结果不占用资源。
              </AlertBar>
            </>
          );
        })()}
      </ConfirmDialog>

      {/* 结束确认 */}
      <ConfirmDialog
        open={!!endDemandTarget}
        title="确认结束需求"
        confirmLabel={endBusy ? '提交中…' : '确认结束并释放保障'}
        cancelLabel="取消"
        busy={endBusy}
        tone="danger"
        onCancel={() => { if (!endBusy) { setEndTarget(null); setEndError(''); } }}
        onConfirm={doEnd}
        testId="confirm-end-demand"
        confirmTestId="btn-confirm-end"
      >
        {endDemandTarget && (() => {
          const gs = guaranteesForDemand(state, endDemandTarget.id);
          const dept = demandDept(state, endDemandTarget);
          const grant = grantForDemand(state, dept, endDemandTarget.serviceId);
          return (
            <>
              {endError && <AlertBar tone="err">{endError}</AlertBar>}
              <KeyValue
                items={[
                  { label: '影响对象', value: `${endDemandTarget.id} ${endDemandTarget.name} · 部门 ${dept}` },
                  { label: '保障释放', value: gs.length ? gs.map((g) => g.id).join('、') : '无关联保障（共享需求）' },
                  { label: '资源变化', value: gs.length ? `释放 ${gs.reduce((s, g) => s + g.input, 0).toLocaleString('en-US')} / ${gs.reduce((s, g) => s + g.output, 0).toLocaleString('en-US')} Token/s 已保障量，恢复为剩余可分配 S` : '不释放保障' },
                  { label: '授权保留', value: grant ? `${formatGrantId(state, grant.id, dept)} 保留（${grant.mode === 'shared' ? '共享模式' : '保障模式'}），窗口外仍可共享调用` : '无有效授权' },
                ]}
              />
              <div className="v3-help">结束后需求不可再评估/变更/开通；如需恢复需新建需求。</div>
            </>
          );
        })()}
      </ConfirmDialog>

      {/* 变更在线需求（从原保障记录进入） */}
      <Drawer
        open={!!changeGuarantee && !!changeDemandRecord}
        title="变更在线需求"
        subtitle={changeGuarantee && changeDemandRecord ? `原保障记录 ${changeGuarantee.id} · 需求 ${changeDemandRecord.id}（当前 v${changeDemandRecord.version}，草稿基于 v${changeBaseVersion}） · ${serviceLabel(state, changeDemandRecord.serviceId)}` : undefined}
        onClose={() => { if (!changeBusy) setChangeGuaranteeId(null); }}
        width={780}
        testId="change-demand-drawer"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setChangeGuaranteeId(null)} disabled={changeBusy}>取消</button>
            <button className="v3-btn ghost" data-testid="btn-refill-change" onClick={() => {
              if (changeDemandRecord) { setChangeForm(demandFromRecord(state, changeDemandRecord)); setChangeErrors({}); setChangeError(''); }
            }} disabled={changeBusy}>重置为当前值</button>
            <LoadingButton busy={changeBusy} onClick={submitChange} data-testid="btn-change-confirm">确认变更（整体生效）</LoadingButton>
          </>
        )}
      >
        {changeDemandRecord && changeGuarantee && (
          <>
            {changeError && <div data-testid="change-error"><AlertBar tone="err">{changeError}</AlertBar></div>}
            {changeValidation && changeValidation.errors.length > 0 && !changeError && (
              <AlertBar tone="warn">表单校验：{changeValidation.errors.join('；')}</AlertBar>
            )}
            <AlertBar tone="info">
              变更动作从原保障记录进入（部门 {guaranteeDept(state, changeGuarantee)}）；确认后在目标时窗先扣回本部门原保障 {changeGuarantee.id} 再评估新分配，版本 v{changeBaseVersion}→v{changeBaseVersion + 1} 整体生效。版本冲突或不可行将失败并保留原保障。
            </AlertBar>
            <div className="v3-card" style={{ marginBottom: 14 }}>
              <div className="v3-card-h"><div className="v3-card-title">变更前后影响</div></div>
              <div className="v3-card-b">
                <div className="v3-grid-2">
                  <div>
                    <div className="v3-section-title">变更前（当前保障）</div>
                    <KeyValue
                      cols={1}
                      items={[
                        { label: '保障记录', value: `${changeGuarantee.id} · 部门 ${guaranteeDept(state, changeGuarantee)} · ${changeGuarantee.status === 'active' ? '生效中' : changeGuarantee.status}` },
                        { label: '双维量', value: `${fmtInt(changeGuarantee.input)} / ${fmtInt(changeGuarantee.output)} Token/s` },
                        { label: '时段', value: guaranteePeriodLabel(changeGuarantee) },
                        { label: '替换本部门原保障后可分配', value: beforeEval ? `${fmtInt(minAllocatable(beforeEval).sInput)} / ${fmtInt(minAllocatable(beforeEval).sOutput)}（缺口 ${fmtInt(beforeEval.gapInput)} / ${fmtInt(beforeEval.gapOutput)}）` : '—' },
                        { label: '原授权', value: (() => { const gr = grantForDemand(state, demandDept(state, changeDemandRecord), changeDemandRecord.serviceId); return gr ? `${formatGrantId(state, gr.id, guaranteeDept(state, changeGuarantee))}（${gr.mode === 'shared' ? '共享模式保留' : '保障模式'}）` : '无有效授权'; })() },
                      ]}
                    />
                  </div>
                  <div>
                    <div className="v3-section-title">变更后（提交预览）</div>
                    {changeValidation?.payload && changePreviewEval ? (
                      <KeyValue
                        cols={1}
                        items={[
                          { label: '需求名称', value: changeValidation.payload.name as string },
                          { label: '部门', value: changeValidation.payload.dept as string },
                          { label: '双维量', value: `${fmtInt(changeValidation.payload.input as number)} / ${fmtInt(changeValidation.payload.output as number)} Token/s` },
                          { label: '时段', value: `${changeValidation.payload.startDate} 至 ${changeValidation.payload.endDate} · 每日 ${changeValidation.payload.dailyStart}–${changeValidation.payload.dailyEnd}` },
                          { label: '替换本部门原保障后可分配', value: `${fmtInt(minAllocatable(changePreviewEval).sInput)} / ${fmtInt(minAllocatable(changePreviewEval).sOutput)}` },
                          { label: '缺口 / 可行性', value: changePreviewEval.feasible ? <Tag tone="ok">无缺口，可整体生效</Tag> : <Tag tone="err">缺口 {fmtInt(changePreviewEval.gapInput)} / {fmtInt(changePreviewEval.gapOutput)}，将失败保留原保障</Tag> },
                        ]}
                      />
                    ) : (
                      <div className="v3-muted">{changePreviewError || changeValidation?.errors[0] || '请先修正表单以预览'}</div>
                    )}
                  </div>
                </div>
                {changePreviewEval && <div style={{ marginTop: 12 }}><EvalWindowsTable evalResult={changePreviewEval} input={Number(changeForm.input) || 1} output={Number(changeForm.output) || 1} compact /></div>}
              </div>
            </div>
            <DemandFields state={state} form={changeForm} setForm={setChangeForm} fieldErrors={changeErrors} disabled={changeBusy} idPrefix="change" />
          </>
        )}
      </Drawer>
    </div>
  );
}

/* ==================== 详情内容 ==================== */

function DemandDetailContent({
  state, demand, navigate, onEvaluate, evalBusy, onActivate, onEnd, onExpand, onOpenChange,
}: {
  state: V3State; demand: DemandRecord; navigate: PageProps['navigate'];
  onEvaluate: () => void; evalBusy: boolean; onActivate: () => void; onEnd: () => void; onExpand: () => void;
  onOpenChange: (g: GuaranteeRecord) => void;
}) {
  const dept = demandDept(state, demand);
  const guarantees = guaranteesForDemand(state, demand.id);
  const grant = grantForDemand(state, dept, demand.serviceId);
  const supply = supplyStatus(state, demand.serviceId);
  const evalResult = demand.evalResult;
  const tight = evalTightest(evalResult, demand.input, demand.output);
  const minAlloc = minAllocatable(evalResult);
  const statusLabel = ({ draft: '草稿', pending_eval: '待评估', gap: '有缺口', deliverable: '可交付', pending_activation: '待开通', active: '已开通/生效', ended: '已结束' } as Record<string, string>)[demand.status] || demand.status;

  return (
    <div>
      {supply.pendingConfirm && (
        <AlertBar tone="warn">
          <strong>共享上限/基线待确认，暂停新增保障：</strong>{supply.reasons.join('；')}。底座将拒绝超额承诺，请先确认有效基线或共享上限。
        </AlertBar>
      )}
      {demand.status === 'active' && (
        <AlertBar tone="ok">
          已开通：保障 {demand.guaranteeId || '—'} 生效中；复用部门原授权 {grant?.id || '—'} 并保留原共享模式供窗口外使用。到期（每日 {demand.dailyEnd}）后自动恢复原共享模式。
        </AlertBar>
      )}
      {demand.status === 'ended' && (
        <AlertBar tone="info">需求已结束；关联保障已释放，部门原共享授权保留。</AlertBar>
      )}
      {demand.mode === 'guarantee' && demand.status !== 'active' && demand.status !== 'ended' && !grant && (
        <AlertBar tone="warn">
          部门尚未授权该服务，开通会被拒绝（NO_GRANT）。请先在 <button className="v3-link" onClick={() => navigate('/services/bindings')}>模型服务 P12</button> 为该部门完成授权。
        </AlertBar>
      )}

      <div className="v3-section-title">需求信息</div>
      <KeyValue
        items={[
          { label: '需求号', value: demand.id },
          { label: '状态', value: <StatusTag status={demand.status} label={statusLabel} /> },
          { label: '需求部门', value: dept },
          { label: '模型版本', value: modelVersionLabel(state, demand.modelId, demand.versionId) },
          { label: '模型服务', value: serviceLabel(state, demand.serviceId) },
          { label: '模式', value: <Tag tone={demand.mode === 'guarantee' ? 'info' : 'ghost'}>{demand.mode === 'guarantee' ? '保障模式' : '共享模式'}</Tag> },
          { label: '需求双维量', value: `${fmtInt(demand.input)} / ${fmtInt(demand.output)} Token/s（命中率 ${fmtPercentRaw(demand.hitRatePct)}）` },
          { label: '保障周期', value: `${demand.startDate} 至 ${demand.endDate}` },
          { label: '每日时段', value: `${demand.dailyStart}–${demand.dailyEnd}（Asia/Shanghai，左闭右开）` },
          { label: '最大并发 / 上下文', value: `${demand.concurrency ?? '—'} / ${demand.contextLen ?? '—'}` },
          { label: '质量要求', value: demand.qualityNote || '—' },
          { label: '当前版本', value: `v${demand.version}` },
        ]}
      />

      <div style={{ height: 16 }} />
      <div className="v3-section-title">关联保障记录（与 P10 共用同一记录）</div>
      {guarantees.length === 0 ? (
        <div className="v3-muted" style={{ marginBottom: 14 }}>
          {demand.mode === 'shared' ? '共享模式需求不写入保障记录，直接使用共享余量。' : '尚未开通保障；评估无缺口后可开通，开通只锁定一次并写入一份保障。'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
          {guarantees.map((g) => {
            const covered = g.status === 'active';
            return (
              <div key={g.id} className="v3-card" style={{ marginBottom: 0 }} data-testid={`demand-guarantee-${g.id}`}>
                <div className="v3-card-b">
                  <div className="v3-flex-between">
                    <div>
                      <span className="v3-strong">{g.id}</span>{' '}
                      <StatusTag status={g.status} label={({ active: '生效中', pending: '待生效', expired: '已过期', released: '已释放' } as Record<string, string>)[g.status] || g.status} />
                      {covered && <Tag tone="info">窗口覆盖时生效</Tag>}
                    </div>
                    <div className="v3-btn-row">
                      {g.status !== 'released' && g.status !== 'expired' && demand.status !== 'ended' && (
                        <button className="v3-btn ghost sm" onClick={() => onOpenChange(g)} data-testid={`btn-change-guarantee-${g.id}`}>变更</button>
                      )}
                    </div>
                  </div>
                  <div style={{ height: 8 }} />
                  <KeyValue
                    items={[
                      { label: '部门', value: guaranteeDept(state, g) },
                      { label: '服务', value: serviceShort(state, g.serviceId) },
                      { label: '原需求', value: g.demandId ? `${g.demandId} · ${state.demands.find((x) => x.id === g.demandId)?.name || '—'}` : '—（授权直接保障）' },
                      { label: '时段', value: guaranteePeriodLabel(g) },
                      { label: '双维量', value: `${fmtInt(g.input)} / ${fmtInt(g.output)} Token/s` },
                      { label: '借用许可', value: g.allowBorrow ? '允许借用' : '禁止借用' },
                      { label: '授权 / 版本', value: `${formatGrantId(state, g.grantId, guaranteeDept(state, g))} · v${g.version}${grant?.mode === 'shared' ? '（原共享授权保留）' : ''}` },
                    ]}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="v3-flex-between" style={{ marginBottom: 8 }}>
        <div className="v3-section-title" style={{ margin: 0 }}>逐窗评估结果（只读，不占用资源）</div>
        <LoadingButton className="v3-btn ghost sm" busy={evalBusy} onClick={onEvaluate} data-testid="btn-detail-eval-inline">重新评估</LoadingButton>
      </div>
      {!evalResult ? (
        <AlertBar tone="info">尚未评估。点击“评估产能”按每日时段与保障边界逐窗演算（不占用资源、不写保障）。</AlertBar>
      ) : (
        <>
          <AlertBar tone={evalResult.feasible ? 'ok' : 'warn'}>
            <strong>{evalResult.feasible ? '可交付' : '存在缺口'}：</strong>{evalResult.summary}
            <div className="v3-help">评估时间 {evalResult.evaluatedAt.replace('T', ' ').replace('+08:00', '')} · 替换本部门原保障后最小可分配 {fmtInt(minAlloc.sInput)} / {fmtInt(minAlloc.sOutput)} Token/s</div>
          </AlertBar>
          {tight.win && (
            <div className="v3-alert info" style={{ marginTop: 8 }}>
              <Icon name="target" size={16} />
              <div>
                <strong>最紧窗口：</strong>{tight.win.date} {tight.win.start}–{tight.win.end} · 可用 {fmtInt(tight.win.cInput)} / {fmtInt(tight.win.cOutput)} · 其他已保障 {fmtInt(tight.win.lOtherInput)} / {fmtInt(tight.win.lOtherOutput)} · 剩余 {fmtInt(tight.win.sInput)} / {fmtInt(tight.win.sOutput)} · 缺口 {fmtInt(tight.win.gapInput)} / {fmtInt(tight.win.gapOutput)}
                <div>瓶颈：{tight.win.bottleneck === 'both' ? '输入与输出' : tight.win.bottleneck === 'input' ? '输入' : tight.win.bottleneck === 'output' ? '输出' : '无'} · {tight.reason}</div>
                {!evalResult.feasible && (
                  <div style={{ marginTop: 6 }}>
                    <button className="v3-link" onClick={onExpand} data-testid="btn-tightest-expand">带模型 / 服务 / 需求上下文去扩产 →</button>
                  </div>
                )}
              </div>
            </div>
          )}
          <div style={{ marginTop: 10 }}>
            <EvalWindowsTable evalResult={evalResult} input={demand.input} output={demand.output} />
          </div>
          <div className="v3-help" style={{ marginTop: 8 }}>
            窗口按 Asia/Shanghai 每日时段、保障起止与跨日边界切分；C=可用，L=其他有效保障，S=max(C−L,0)，G=max(需求−S,0)。评估不占用资源；预览后若发生故障/并发变更，开通或变更时会重新校验，不能超额承诺。
          </div>
        </>
      )}
    </div>
  );
}