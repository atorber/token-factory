import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import { addDays, dayEndMs, dayStartMs, labelStatus, parseMs, useV3Store } from '../../mock';
import type { AppRecord, GrantRecord, GuaranteeRecord } from '../../mock';
import {
  authorizedServiceIds, canConfigureService, canManageApp, canTrialService, filterAppsForIdentity,
  filterGrantsForIdentity, filterServicesForIdentity,
} from '../../permissions';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton,
  Modal, PageHeader, Pagination, Tabs, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtMs, fmtPercent, fmtTokens } from '../../format';
import {
  appStatusLabel, copyText, findActiveGuarantee, findGrantGuarantees, fmtDateOnly, fmtDateRange,
  Field, fmtDateTime, grantModeLabel, keyStatusLabel, maskKey, policyLabel, statusTone,
  syncSeqCounter, todayOf,
} from './shared';
import { TrialPanel } from './TrialPanel';

type KeyRec = AppRecord['keys'][number];

/* ==================== 新建应用 ==================== */

function NewAppModal({
  open, onClose, onCreated, notify,
}: {
  open: boolean; onClose: () => void; onCreated: (app: AppRecord) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions, tx } = useV3Store();
  const [name, setName] = useState('');
  const [dept, setDept] = useState('');
  const [owner, setOwner] = useState('');
  const [description, setDescription] = useState('');
  const [formErr, setFormErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(''); setDept(''); setOwner(''); setDescription(''); setFormErr(''); setBusy(false);
  }, [open]);

  const submit = () => {
    if (busy) return;
    const nm = name.trim();
    if (!nm) { setFormErr('请填写应用名称'); return; }
    if (state.apps.some((a) => a.name === nm)) { setFormErr(`应用「${nm}」已存在，请更换名称`); return; }
    setBusy(true);
    setFormErr('');
    try {
      syncSeqCounter(state, tx, 'app', state.apps.map((a) => a.id), /^A(\d+)$/);
      const res = actions.createApp({
        name: nm, dept: dept.trim() || undefined, owner: owner.trim() || undefined, description: description.trim() || undefined,
      });
      if (!res.ok) { setFormErr(res.error || '创建应用失败'); return; }
      const app = res.data as AppRecord;
      notify(`业务应用「${app.name}」（${app.id}）已创建，可继续授权服务与发放 API Key`, 'ok');
      onCreated(app);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="创建业务应用"
      onClose={() => { if (!busy) onClose(); }}
      width={560}
      testId="new-app-modal"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <LoadingButton className="v3-btn primary" busy={busy} onClick={submit} data-testid="btn-create-app-submit">创建应用</LoadingButton>
        </>
      )}
    >
      <div className="v3-form-grid">
        <Field label="应用名称" required full error={formErr && !name.trim() ? formErr : undefined} help="全局唯一；应用只统计用量与质量指标">
          <input className="v3-input" data-testid="new-app-name" value={name} placeholder="例如：新业务助手" onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="部门">
          <input className="v3-input" data-testid="new-app-dept" value={dept} placeholder="例如：运营部" onChange={(e) => setDept(e.target.value)} />
        </Field>
        <Field label="负责人">
          <input className="v3-input" data-testid="new-app-owner" value={owner} placeholder="默认：综合操作员" onChange={(e) => setOwner(e.target.value)} />
        </Field>
        <Field label="说明" full>
          <input className="v3-input" data-testid="new-app-desc" value={description} placeholder="可选：应用用途说明" onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
      {formErr && <div className="v3-mt-12"><AlertBar tone="err">{formErr}</AlertBar></div>}
    </Modal>
  );
}

/* ==================== 新增授权 ==================== */

function NewGrantModal({
  app, open, onClose, notify,
}: {
  app: AppRecord; open: boolean; onClose: () => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions, tx } = useV3Store();
  const today = todayOf(state);
  const [serviceId, setServiceId] = useState('');
  const [mode, setMode] = useState<'shared' | 'guarantee'>('shared');
  const [demandRef, setDemandRef] = useState('');
  const [rpm, setRpm] = useState('300');
  const [tpm, setTpm] = useState('3000000');
  const [conc, setConc] = useState('32');
  const [validTo, setValidTo] = useState('');
  const [allowBorrow, setAllowBorrow] = useState(false);
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [hitRatePct, setHitRatePct] = useState('70');
  const [dailyStart, setDailyStart] = useState('00:00');
  const [dailyEnd, setDailyEnd] = useState('24:00');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState('');
  const [formErr, setFormErr] = useState('');
  const [busy, setBusy] = useState(false);

  const appDemands = state.demands.filter((d) => d.appId === app.id && d.status !== 'ended');

  useEffect(() => {
    if (!open) return;
    setServiceId('');
    setMode('shared');
    setDemandRef('');
    setRpm('300'); setTpm('3000000'); setConc('32');
    setValidTo('');
    setAllowBorrow(false);
    setInput(''); setOutput(''); setHitRatePct('70');
    setDailyStart('00:00'); setDailyEnd('24:00'); setStartDate(today); setEndDate('');
    setFormErr(''); setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, app.id]);

  const existingActive = state.grants.filter((g) => g.appId === app.id && g.status === 'active');
  const selectedSvc = state.services.find((s) => s.id === serviceId);

  const applyDemand = (id: string) => {
    setDemandRef(id);
    const d = state.demands.find((x) => x.id === id);
    if (!d) return;
    setMode(d.mode === 'guarantee' ? 'guarantee' : 'shared');
    if (d.serviceId) setServiceId(d.serviceId);
    if (d.mode === 'guarantee') {
      setInput(String(d.input));
      setOutput(String(d.output));
      setHitRatePct(String(d.hitRatePct));
      setDailyStart(d.dailyStart);
      setDailyEnd(d.dailyEnd);
      setStartDate(d.startDate);
      setEndDate(d.endDate || '');
    }
  };

  const submit = () => {
    if (busy) return;
    setFormErr('');
    if (!serviceId) { setFormErr('请选择要授权的模型服务'); return; }
    if (!selectedSvc) { setFormErr('所选服务不存在'); return; }
    if (selectedSvc.status !== 'enabled') { setFormErr(`模型服务 ${selectedSvc.callId} 未启用，无法授权；请先在模型服务中发布/启用`); return; }
    const act = existingActive.find((g) => g.serviceId === serviceId);
    if (act) { setFormErr(`应用 ${app.name} 已授权服务 ${selectedSvc.callId}（${act.id}），同一 app×service 唯一，请编辑现有授权`); return; }
    const rpmN = Number(rpm); const tpmN = Number(tpm); const concN = Number(conc);
    if (!Number.isInteger(rpmN) || rpmN <= 0) { setFormErr('RPM 须为正整数'); return; }
    if (!Number.isInteger(tpmN) || tpmN <= 0) { setFormErr('TPM 须为正整数'); return; }
    if (!Number.isInteger(concN) || concN <= 0) { setFormErr('最大并发须为正整数'); return; }
    if (validTo.trim() && !Number.isFinite(Date.parse(validTo.trim()))) { setFormErr('有效期至格式无效，请输入 ISO 时间（如 2027-01-10T00:00:00+08:00）或留空'); return; }
    let guarantee: { input: number; output: number; hitRatePct: number; dailyStart: string; dailyEnd: string; startDate: string; endDate?: string } | undefined;
    if (mode === 'guarantee') {
      const gi = Number(input); const go = Number(output); const hr = Number(hitRatePct);
      if (!Number.isFinite(gi) || gi <= 0 || !Number.isFinite(go) || go <= 0) { setFormErr('保障量须为正数（输入/输出 Token/s）'); return; }
      if (!Number.isFinite(hr) || hr < 0 || hr > 100) { setFormErr('预计命中率须在 0–100% 之间'); return; }
      if (startDate && endDate && endDate < startDate) { setFormErr('保障结束日期不能早于开始日期'); return; }
      guarantee = {
        input: gi, output: go, hitRatePct: hr, dailyStart, dailyEnd, startDate: startDate || today,
        ...(endDate ? { endDate } : {}),
      };
    }
    setBusy(true);
    try {
      if (guarantee) syncSeqCounter(state, tx, 'guarantee', state.guarantees.map((g) => g.id), /^G-(\d+)$/);
      const res = actions.grantServiceAccess({
        appId: app.id,
        serviceId,
        mode,
        allowBorrow: mode === 'guarantee' ? allowBorrow : false,
        rpm: rpmN, tpm: tpmN, maxConcurrency: concN,
        validFrom: state.clock,
        validTo: validTo.trim() || null,
        guarantee,
      });
      if (!res.ok) { setFormErr(res.error || '授权失败'); return; }
      const data = res.data as { grant: GrantRecord; guarantee?: GuaranteeRecord };
      notify(
        data.guarantee
          ? `已为 ${app.id} 授权 ${selectedSvc.callId}（保障 ${fmtInt(data.guarantee.input)} / ${fmtInt(data.guarantee.output)} Token/s，${data.guarantee.allDay ? '全天' : `${data.guarantee.dailyStart}–${data.guarantee.dailyEnd}`}）`
          : `已为 ${app.id} 授权 ${selectedSvc.callId}（共享模式）`,
        'ok',
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`新增服务授权 · ${app.id} ${app.name}`}
      onClose={() => { if (!busy) onClose(); }}
      width={680}
      testId="new-grant-modal"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <LoadingButton className="v3-btn primary" busy={busy} onClick={submit} data-testid="btn-submit-grant">确认授权</LoadingButton>
        </>
      )}
    >
      <div className="v3-form-grid">
        <Field label="模型服务" required help="仅启用中的服务可授权；同一应用×服务仅允许一条生效授权。状态为未启用的服务将被拒绝。">
          <select className="v3-select" data-testid="grant-service-select" value={serviceId} onChange={(e) => { setServiceId(e.target.value); setFormErr(''); }}>
            <option value="">选择模型服务</option>
            {state.services.map((s) => {
              const dup = existingActive.some((g) => g.serviceId === s.id);
              return (
                <option key={s.id} value={s.id}>
                  {s.id} · {s.callId} · {s.status === 'enabled' ? '已启用' : s.status === 'draft' ? '草稿' : '已停用'}{dup ? ' · 已授权' : ''}
                </option>
              );
            })}
          </select>
        </Field>
        <Field label="授权模式" required help="共享：使用共享余量；保障：按双维量锁定时段保障（校验余量），共享与保障可并存（不同服务）。">
          <select className="v3-select" data-testid="grant-mode-select" value={mode} onChange={(e) => { setMode(e.target.value as 'shared' | 'guarantee'); setFormErr(''); }}>
            <option value="shared">共享</option>
            <option value="guarantee">保障</option>
          </select>
        </Field>
        <Field label="引用已有生产需求（可选）" full help="选择后带入需求的服务、模式、双维量、时段与日期；无匹配需求可留空手工填写。">
          <select className="v3-select" data-testid="grant-demand-select" value={demandRef} onChange={(e) => applyDemand(e.target.value)}>
            <option value="">不引用（手工填写）</option>
            {appDemands.map((d) => (
              <option key={d.id} value={d.id}>{d.id} · {d.name} · {d.mode === 'guarantee' ? '保障' : '共享'} · {fmtInt(d.input)} / {fmtInt(d.output)}</option>
            ))}
          </select>
        </Field>

        {mode === 'guarantee' && (
          <>
            <Field label="保障输入量（Token/s）" required>
              <input type="number" min={1} className="v3-input" data-testid="grant-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="例如：30000" />
            </Field>
            <Field label="保障输出量（Token/s）" required>
              <input type="number" min={1} className="v3-input" data-testid="grant-output" value={output} onChange={(e) => setOutput(e.target.value)} placeholder="例如：6000" />
            </Field>
            <Field label="预计命中率（%）" help="0–100%，默认 70%">
              <input type="number" min={0} max={100} className="v3-input" data-testid="grant-hitrate" value={hitRatePct} onChange={(e) => setHitRatePct(e.target.value)} />
            </Field>
            <Field label="每日保障时段">
              <div className="svc-time-pair">
                <input className="v3-input" data-testid="grant-daily-start" value={dailyStart} onChange={(e) => setDailyStart(e.target.value)} placeholder="09:00" aria-label="每日开始时间" />
                <span>—</span>
                <input className="v3-input" data-testid="grant-daily-end" value={dailyEnd} onChange={(e) => setDailyEnd(e.target.value)} placeholder="18:00" aria-label="每日结束时间" />
              </div>
            </Field>
            <Field label="保障开始日期">
              <input type="date" className="v3-input" data-testid="grant-start-date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="保障结束日期" help="留空表示长期有效">
              <input type="date" className="v3-input" data-testid="grant-end-date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <div className="v3-field full">
              <label className="v3-checkbox-row">
                <input type="checkbox" data-testid="grant-allow-borrow" checked={allowBorrow} onChange={(e) => setAllowBorrow(e.target.checked)} />
                <span>允许借用：原应用空闲时，其未使用保障受可用余量约束可借出（借出量不增加可分配余量）</span>
              </label>
            </div>
          </>
        )}

        <Field label="RPM（每分钟请求数）" required>
          <input type="number" min={1} className="v3-input" data-testid="grant-rpm" value={rpm} onChange={(e) => setRpm(e.target.value)} />
        </Field>
        <Field label="TPM（每分钟输入+输出 Token）" required help="低于保障需求下限 ((输入+输出)×60) 时将冲突拒绝">
          <input type="number" min={1} className="v3-input" data-testid="grant-tpm" value={tpm} onChange={(e) => setTpm(e.target.value)} />
        </Field>
        <Field label="最大并发" required>
          <input type="number" min={1} className="v3-input" data-testid="grant-concurrency" value={conc} onChange={(e) => setConc(e.target.value)} />
        </Field>
        <Field label="有效期至" help="留空表示长期有效；示例 2027-01-10T00:00:00+08:00">
          <input className="v3-input" data-testid="grant-valid-to" value={validTo} onChange={(e) => setValidTo(e.target.value)} placeholder="留空 = 长期有效" />
        </Field>
      </div>
      {formErr && <div className="v3-mt-12" data-testid="grant-form-error"><AlertBar tone="err">{formErr}</AlertBar></div>}
    </Modal>
  );
}

/* ==================== 编辑授权 ==================== */

function EditGrantModal({
  app, grant, open, onClose, notify,
}: {
  app: AppRecord; grant: GrantRecord | null; open: boolean; onClose: () => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions } = useV3Store();
  const [rpm, setRpm] = useState('');
  const [tpm, setTpm] = useState('');
  const [conc, setConc] = useState('');
  const [validTo, setValidTo] = useState('');
  const [allowBorrow, setAllowBorrow] = useState(false);
  const [formErr, setFormErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !grant) return;
    setRpm(String(grant.limits.rpm));
    setTpm(String(grant.limits.tpm));
    setConc(String(grant.limits.maxConcurrency));
    setValidTo(grant.validTo || '');
    setAllowBorrow(grant.allowBorrow);
    setFormErr('');
    setBusy(false);
  }, [open, grant?.id]);

  if (!grant) return null;
  const svc = state.services.find((s) => s.id === grant.serviceId);
  const guard = findActiveGuarantee(state, grant);
  const minTpm = guard ? (guard.input + guard.output) * 60 : null;

  const submit = () => {
    if (busy) return;
    setFormErr('');
    const r = Number(rpm); const t = Number(tpm); const c = Number(conc);
    if (!Number.isInteger(r) || r <= 0) { setFormErr('RPM 须为正整数'); return; }
    if (!Number.isInteger(t) || t <= 0) { setFormErr('TPM 须为正整数'); return; }
    if (!Number.isInteger(c) || c <= 0) { setFormErr('最大并发须为正整数'); return; }
    if (validTo.trim() && !Number.isFinite(Date.parse(validTo.trim()))) { setFormErr('有效期至格式无效，请输入 ISO 时间或留空'); return; }
    setBusy(true);
    try {
      const res = actions.updateGrant({
        grantId: grant.id,
        patch: {
          limits: { rpm: r, tpm: t, maxConcurrency: c },
          validTo: validTo.trim() || null,
          ...(guard ? { allowBorrow } : {}),
        },
      });
      if (!res.ok) { setFormErr(res.error || '保存授权失败'); return; }
      notify(`授权 ${grant.id} 已更新（RPM ${fmtInt(r)} / TPM ${fmtInt(t)} / 并发 ${fmtInt(c)}）`, 'ok');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`编辑授权 · ${app.id} × ${svc?.callId || grant.serviceId}`}
      onClose={() => { if (!busy) onClose(); }}
      width={580}
      testId="edit-grant-modal"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <LoadingButton className="v3-btn primary" busy={busy} onClick={submit} data-testid="btn-save-grant">保存修改</LoadingButton>
        </>
      )}
    >
      <KeyValue
        cols={2}
        items={[
          { label: '授权 ID', value: <span className="v3-mono">{grant.id}</span> },
          { label: '授权模式', value: <Tag tone={grant.mode === 'guarantee' ? 'brand' : 'ghost'}>{grantModeLabel(grant.mode)}</Tag> },
          { label: '服务', value: `${grant.serviceId} · ${svc?.displayName || svc?.callId || '—'}` },
          { label: '关联保障', value: guard ? `${guard.id} · ${fmtInt(guard.input)} / ${fmtInt(guard.output)} Token/s` : '无（共享授权）' },
        ]}
      />
      <div className="v3-divider" />
      <div className="v3-form-grid">
        <Field label="RPM（每分钟请求数）" required>
          <input type="number" min={1} className="v3-input" data-testid="edit-grant-rpm" value={rpm} onChange={(e) => setRpm(e.target.value)} />
        </Field>
        <Field
          label="TPM（每分钟 Token）"
          required
          help={minTpm ? `低于保障需求下限 ${fmtInt(minTpm)} 时将被冲突拒绝` : '输入+输出计数'}
          error={minTpm && Number(tpm) > 0 && Number(tpm) < minTpm ? `当前值低于保障需求下限 ${fmtInt(minTpm)}，保存将被拒绝` : undefined}
        >
          <input type="number" min={1} className="v3-input" data-testid="edit-grant-tpm" value={tpm} onChange={(e) => setTpm(e.target.value)} />
        </Field>
        <Field label="最大并发" required>
          <input type="number" min={1} className="v3-input" data-testid="edit-grant-concurrency" value={conc} onChange={(e) => setConc(e.target.value)} />
        </Field>
        <Field label="有效期至" help="留空表示长期有效">
          <input className="v3-input" data-testid="edit-grant-valid-to" value={validTo} onChange={(e) => setValidTo(e.target.value)} placeholder="留空 = 长期有效" />
        </Field>
        {guard && (
          <div className="v3-field full">
            <label className="v3-checkbox-row">
              <input type="checkbox" data-testid="edit-grant-allow-borrow" checked={allowBorrow} onChange={(e) => setAllowBorrow(e.target.checked)} />
              <span>允许借用（同步保障记录借用许可）</span>
            </label>
          </div>
        )}
      </div>
      {formErr && <div className="v3-mt-12" data-testid="edit-grant-error"><AlertBar tone="err">{formErr}</AlertBar></div>}
    </Modal>
  );
}

/* ==================== 服务授权 Tab ==================== */

function BorrowBlock({ app, grant }: { app: AppRecord; grant: GrantRecord }) {
  const { state, selectors } = useV3Store();
  const cap = selectors.computeBorrowCap(state, app.id, grant.serviceId);
  const stop = cap.stopNewBorrow;
  return (
    <div className={`svc-borrow-box ${stop ? 'reclaiming' : ''}`} data-testid={`borrow-cap-${grant.id}`}>
      <div className="svc-borrow-head">
        <div>
          <strong>借用上限（可借）</strong>
          <span className="svc-borrow-big">{fmtInt(cap.maxBorrowInput)} / {fmtInt(cap.maxBorrowOutput)}</span>
          <span className="v3-muted v3-small"> Token/s</span>
        </div>
        <div className="v3-flex v3-wrap">
          {grant.allowBorrow ? <Tag tone="ok">允许借用</Tag> : <Tag tone="warn">禁止借用</Tag>}
          {stop && <Tag tone="err" dot>已停止新增借用</Tag>}
        </div>
      </div>
      <div className="svc-borrow-grid">
        <div><span>未使用保障</span><strong className="v3-num">{fmtInt(cap.unusedInput)} / {fmtInt(cap.unusedOutput)}</strong></div>
        <div><span>当前在借</span><strong className="v3-num">{fmtInt(cap.activeBorrowInput)} / {fmtInt(cap.activeBorrowOutput)}</strong></div>
        <div><span>回收中</span><strong className={`v3-num ${cap.reclaimingInput + cap.reclaimingOutput > 0 ? 'v3-text-warn' : ''}`}>{fmtInt(cap.reclaimingInput)} / {fmtInt(cap.reclaimingOutput)}</strong></div>
        <div><span>当前可用余量</span><strong className="v3-num">{fmtInt(cap.availableNowInput)} / {fmtInt(cap.availableNowOutput)}</strong></div>
        <div><span>服务剩余可分配</span><strong className="v3-num">{fmtInt(cap.serviceRemainingInput)} / {fmtInt(cap.serviceRemainingOutput)}</strong></div>
        <div><span>服务保障缺口</span><strong className={`v3-num ${cap.serviceGapInput + cap.serviceGapOutput > 0 ? 'v3-text-err' : ''}`}>{fmtInt(cap.serviceGapInput)} / {fmtInt(cap.serviceGapOutput)}</strong></div>
      </div>
      <div className="v3-help">借用口径：借出量不增加剩余可分配；原应用需求回升时停止新增借用并回收（在途 15 分钟后归还）。当前：{cap.reason}</div>
      {stop && (
        <div className="v3-mt-8">
          <AlertBar tone="warn">
            {state.faults.guaranteeRecover
              ? '保障流量回升（演示开关开启）：A01 实时用量上升，已停止新增借用，活动借用置为“回收中”；推进模拟时间 ≥15 分钟后归还。'
              : '存在借用回收中：已停止新增借用，待回收完成后恢复。'}
          </AlertBar>
        </div>
      )}
    </div>
  );
}

function GrantsTab({
  app, canManage, notify,
}: {
  app: AppRecord; canManage: boolean;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, identity, actions } = useV3Store();
  const [newOpen, setNewOpen] = useState(false);
  const [editGrantId, setEditGrantId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<GrantRecord | null>(null);
  const [revokeErr, setRevokeErr] = useState('');
  const [busyRevoke, setBusyRevoke] = useState(false);
  const [busyBorrowId, setBusyBorrowId] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState('');

  const grants = filterGrantsForIdentity(state, identity, state.grants)
    .filter((g) => g.appId === app.id)
    .slice()
    .sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || a.id.localeCompare(b.id));
  const editGrant = editGrantId ? state.grants.find((g) => g.id === editGrantId) || null : null;
  const borrows = state.borrows.filter((b) => b.lenderAppId === app.id || b.borrowerAppId === app.id);
  const anyReclaiming = borrows.some((b) => b.status === 'reclaiming');
  const activeGrantsCount = grants.filter((g) => g.status === 'active').length;

  useEffect(() => {
    setEditGrantId(null); setRevokeTarget(null); setRevokeErr(''); setActionErr(''); setNewOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id]);

  const toggleBorrow = async (g: GrantRecord) => {
    if (busyBorrowId) return;
    setBusyBorrowId(g.id);
    setActionErr('');
    try {
      const res = actions.setBorrowPolicy({ grantId: g.id, allowBorrow: !g.allowBorrow });
      if (!res.ok) {
        setActionErr(res.error || '借用策略更新失败');
        return;
      }
      notify(g.allowBorrow ? '已禁止该保障授权借用' : '已允许该保障授权借用（受未使用保障与可用余量约束）', 'ok');
    } finally {
      setBusyBorrowId(null);
    }
  };

  const confirmRevoke = () => {
    if (!revokeTarget || busyRevoke) return;
    setBusyRevoke(true);
    setRevokeErr('');
    try {
      const res = actions.revokeGrant({ grantId: revokeTarget.id });
      if (!res.ok) {
        setRevokeErr(res.error || '撤销授权失败');
        return;
      }
      notify(`已撤销 ${app.id} × ${revokeTarget.serviceId} 授权；关联保障已释放，借用置回收中，应用负责人权限即时失效`, 'ok');
      setRevokeTarget(null);
    } finally {
      setBusyRevoke(false);
    }
  };

  return (
    <div className="svc-tab-body">
      <div className="svc-tab-toolbar">
        <div>
          <div className="svc-section-title">服务授权（{activeGrantsCount} 条生效）</div>
          <div className="v3-help">共享与保障并存；同一 app×service 唯一生效授权；保障量须通过余量校验；撤销后释放关联保障、借用置回收中。</div>
        </div>
        {canManage && (
          <button className="v3-btn primary" data-testid="btn-grant-service" onClick={() => { setActionErr(''); setNewOpen(true); }}>
            <Icon name="plus" size={15} /> 新增授权
          </button>
        )}
      </div>

      {!canManage && (
        <div className="v3-mt-8">
          <AlertBar tone="info">应用负责人只读：运营侧授权、撤权、保障与借用策略配置不可操作；可管理本应用 API Key、体验已授权服务与查看本应用记录。</AlertBar>
        </div>
      )}
      {state.faults.guaranteeRecover && (app.id === 'A01' || anyReclaiming) && (
        <div className="v3-mt-8" data-testid="guarantee-recover-alert">
          <AlertBar tone="warn">
            保障流量回升（演示开关）：{app.id === 'A01' ? 'A01 实时用量已升至 42,000 / 8,400 Token/s，' : ''}已停止新增借用（可借上限置 0），相关借用显示“回收中”，推进模拟时间 ≥15 分钟后归还。
          </AlertBar>
        </div>
      )}
      {actionErr && <div className="v3-mt-8" data-testid="grant-action-error"><AlertBar tone="err">{actionErr}</AlertBar></div>}

      {grants.length === 0 ? (
        <div className="v3-mt-12">
          <EmptyState
            icon="briefcase"
            title="尚未授权任何模型服务"
            desc={canManage ? '为应用授权已启用的模型服务后，该应用即可凭 API Key 调用；如需保障可按双维量开通并校验余量。' : '当前应用尚未获得任何服务授权；如有疑问请联系平台运营。'}
            action={canManage ? <button className="v3-btn primary" data-testid="btn-empty-grant" onClick={() => setNewOpen(true)}>新增授权</button> : undefined}
          />
        </div>
      ) : (
        <div className="svc-grant-list v3-mt-12">
          {grants.map((g) => {
            const svc = state.services.find((s) => s.id === g.serviceId);
            const guard = findActiveGuarantee(state, g);
            const allGuarantees = findGrantGuarantees(state, g);
            const released = allGuarantees.filter((x) => x.status === 'released');
            return (
              <div key={g.id} className={`svc-grant-card ${g.status !== 'active' ? 'inactive' : ''}`} data-testid={`app-grant-${g.id}`}>
                <div className="svc-grant-head">
                  <div className="v3-flex v3-wrap">
                    <strong>{svc ? `${svc.displayName || svc.callId}` : g.serviceId}</strong>
                    <span className="v3-muted v3-small">{g.serviceId} · {svc?.callId || '—'}</span>
                    <Tag tone={g.mode === 'guarantee' ? 'brand' : 'ghost'}>{grantModeLabel(g.mode)}</Tag>
                    <Tag tone={statusTone(g.status)} dot>{labelStatus(g.status)}</Tag>
                  </div>
                  {canManage && g.status === 'active' && (
                    <div className="v3-btn-row">
                      {g.mode === 'guarantee' && (
                        <LoadingButton
                          className="v3-btn ghost sm"
                          busy={busyBorrowId === g.id}
                          onClick={() => toggleBorrow(g)}
                          data-testid="btn-toggle-borrow"
                        >
                          {g.allowBorrow ? '禁止借用' : '允许借用'}
                        </LoadingButton>
                      )}
                      <button className="v3-btn ghost sm" data-testid="btn-edit-grant" onClick={() => { setActionErr(''); setEditGrantId(g.id); }}>编辑授权</button>
                      <button className="v3-btn danger sm" data-testid="btn-revoke-grant" onClick={() => { setRevokeErr(''); setRevokeTarget(g); }}>撤销授权</button>
                    </div>
                  )}
                </div>

                <KeyValue
                  cols={3}
                  items={[
                    { label: '限流（RPM / TPM / 并发）', value: <span className="v3-num">{fmtInt(g.limits.rpm)} / {fmtInt(g.limits.tpm)} / {fmtInt(g.limits.maxConcurrency)}</span> },
                    { label: '有效期', value: fmtDateRange(g.validFrom, g.validTo) },
                    { label: '借用许可', value: g.mode === 'guarantee' ? (g.allowBorrow ? '允许借用' : '禁止借用') : '共享不涉及借用' },
                    {
                      label: '保障量与时窗',
                      value: guard
                        ? `${fmtInt(guard.input)} / ${fmtInt(guard.output)} Token/s · ${guard.allDay ? '全天' : `${guard.dailyStart}–${guard.dailyEnd}`} · ${fmtDateRange(guard.startDate, guard.endDate)}`
                        : g.mode === 'guarantee'
                          ? (released.length > 0 ? `保障已释放（${released.map((x) => x.id).join('、')}）` : '无生效保障')
                          : '使用共享余量',
                    },
                    { label: '关联保障记录', value: guard ? `${guard.id} · 生效中` : allGuarantees.length ? allGuarantees.map((x) => `${x.id} ${labelStatus(x.status)}`).join('、') : '—' },
                    { label: '授权 ID', value: <span className="v3-mono">{g.id}</span> },
                  ]}
                />

                {g.mode === 'guarantee' && g.status === 'active' && <BorrowBlock app={app} grant={g} />}
                {g.mode === 'shared' && g.status === 'active' && (
                  <div className="svc-note v3-mt-8">共享授权：不占用保障，使用服务共享余量；如需时段保障请新增保障授权（引用生产需求）或联系运营在需求页开通。</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {borrows.length > 0 && (
        <div className="svc-card v3-mt-12">
          <div className="svc-card-title-row">
            <strong>借用记录</strong>
            <span className="v3-help">借出方为原保障应用，借入方使用共享/借用余量；回收中显示在途归还进度。</span>
          </div>
          <div className="svc-table-wrap v3-mt-8">
            <table className="v3-table">
              <thead>
                <tr>
                  <th>记录</th>
                  <th>角色</th>
                  <th>对方应用</th>
                  <th>服务</th>
                  <th className="num">借用量（输入 / 输出）</th>
                  <th>状态</th>
                  <th>归还进度</th>
                </tr>
              </thead>
              <tbody>
                {borrows.map((b) => {
                  const isLender = b.lenderAppId === app.id;
                  const otherId = isLender ? b.borrowerAppId : b.lenderAppId;
                  const other = state.apps.find((a) => a.id === otherId);
                  return (
                    <tr key={b.id} data-testid={`borrow-row-${b.id}`}>
                      <td className="v3-mono">{b.id}</td>
                      <td><Tag tone={isLender ? 'brand' : 'ghost'}>{isLender ? '借出方' : '借入方'}</Tag></td>
                      <td>{otherId} {other?.name || ''}</td>
                      <td>{b.serviceId}</td>
                      <td className="num v3-num">{fmtInt(b.input)} / {fmtInt(b.output)}</td>
                      <td>
                        <Tag tone={b.status === 'active' ? 'ok' : b.status === 'reclaiming' ? 'warn' : 'ghost'} dot>
                          {b.status === 'active' ? '借用中' : b.status === 'reclaiming' ? '回收中' : '已归还'}
                        </Tag>
                      </td>
                      <td className="v3-small">
                        {b.status === 'returned'
                          ? `已归还 ${fmtInt(b.returnedInput)} / ${fmtInt(b.returnedOutput)} · ${fmtDateTime(b.returnedAt)}`
                          : b.status === 'reclaiming'
                            ? `回收中：已归还 ${fmtInt(b.returnedInput)} / ${fmtInt(b.returnedOutput)}（推进 ≥15 分钟归还）`
                            : '尚未归还（原应用允许借用）'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {newOpen && canManage && (
        <NewGrantModal app={app} open={newOpen} onClose={() => setNewOpen(false)} notify={notify} />
      )}
      {editGrant && canManage && (
        <EditGrantModal app={app} grant={editGrant} open onClose={() => setEditGrantId(null)} notify={notify} />
      )}

      <ConfirmDialog
        open={!!revokeTarget}
        title={`撤销授权 · ${app.id} × ${revokeTarget?.serviceId || ''}`}
        confirmLabel="确认撤销"
        tone="danger"
        busy={busyRevoke}
        onCancel={() => { if (!busyRevoke) setRevokeTarget(null); }}
        onConfirm={confirmRevoke}
        testId="revoke-grant-confirm"
        confirmTestId="btn-revoke-grant-confirm"
      >
        {revokeTarget && (() => {
          const guards = findGrantGuarantees(state, revokeTarget).filter((x) => x.status === 'active' || x.status === 'pending');
          const relatedBorrows = state.borrows.filter((b) => b.status === 'active' && (b.lenderAppId === app.id || b.borrowerGrantId === revokeTarget.id));
          return (
            <>
              <div>确认撤销应用 <strong>{app.name}</strong> 对服务 <strong>{revokeTarget.serviceId}</strong> 的授权？</div>
              <div className="v3-mt-8 v3-text-2">撤销后该应用立即失去调用权限；应用负责人权限动态失效；关联保障释放，活动借用置为回收中。</div>
              <ul className="svc-impact-list">
                <li>关联保障：{guards.length ? guards.map((x) => `${x.id}（${fmtInt(x.input)} / ${fmtInt(x.output)}）`).join('、') : '无生效保障'}</li>
                <li>活动借用：{relatedBorrows.length ? relatedBorrows.map((b) => `${b.id}（${fmtInt(b.input)} / ${fmtInt(b.output)}）→ 回收中`).join('、') : '无活动借用'}</li>
                <li>授权记录：保留为“已撤销”，历史请求不回溯改写。</li>
              </ul>
              {revokeErr && <AlertBar tone="err">{revokeErr}</AlertBar>}
            </>
          );
        })()}
      </ConfirmDialog>
    </div>
  );
}

/* ==================== API Key Tab ==================== */

function SecretRevealModal({
  reveal, onClose, notify,
}: {
  reveal: { title: string; name: string; value: string; tail: string } | null;
  onClose: () => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [reveal?.value]);
  if (!reveal) return null;
  const doCopy = async () => {
    const ok = await copyText(reveal.value);
    if (ok) {
      setCopied(true);
      notify('完整 API Key 已复制', 'ok');
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      notify('复制失败，请手动选择复制', 'warn');
    }
  };
  return (
    <Modal
      open
      title={reveal.title}
      onClose={onClose}
      width={600}
      testId="secret-reveal-modal"
      footer={<button className="v3-btn primary" onClick={onClose} data-testid="btn-close-reveal">我已保存，关闭</button>}
    >
      <AlertBar tone="warn">
        完整 API Key <strong>仅在本次展示一次</strong>；关闭后列表与详情只显示尾号（••••-{reveal.tail}），请立即复制保存，切勿通过明文渠道传播。
      </AlertBar>
      <div className="svc-secret-box v3-mt-12">
        <div className="svc-secret-head">
          <span>{reveal.name} · 尾号 {reveal.tail}</span>
          <button className="v3-btn ghost sm" onClick={doCopy} data-testid="btn-copy-secret">
            <Icon name="copy" size={14} /> {copied ? '已复制' : '复制完整 Key'}
          </button>
        </div>
        <code className="svc-secret-value" data-testid="secret-value">{reveal.value}</code>
      </div>
      <div className="v3-help v3-mt-8">该 Key 仅用于 V3 模拟网关校验（演示值，非真实凭据）；操作日志自动脱敏为尾号。</div>
    </Modal>
  );
}

function KeysTab({
  app, canManage, notify,
}: {
  app: AppRecord; canManage: boolean;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions, tx } = useV3Store();
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueName, setIssueName] = useState('');
  const [issueErr, setIssueErr] = useState('');
  const [busyIssue, setBusyIssue] = useState(false);
  const [rotateTarget, setRotateTarget] = useState<KeyRec | null>(null);
  const [disableTarget, setDisableTarget] = useState<KeyRec | null>(null);
  const [keyErr, setKeyErr] = useState('');
  const [busyKey, setBusyKey] = useState(false);
  const [actionErr, setActionErr] = useState('');
  const [reveal, setReveal] = useState<{ title: string; name: string; value: string; tail: string } | null>(null);

  useEffect(() => {
    setIssueOpen(false); setRotateTarget(null); setDisableTarget(null); setKeyErr(''); setActionErr(''); setReveal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id]);

  const keys = app.keys.slice().sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1));

  // 底座兼容：seed 中已有 KEY-<app>-1 而 seq.key 初始为 0，首次发放/轮换会复用同一 Key ID。
  // 通过受控 tx 在发放/轮换前把 seq.key 对齐到已有最大编号，确保新 Key ID 唯一（不改共享文件）。
  const syncKeySeq = () => {
    const maxUsed = Math.max(
      0,
      ...state.apps.flatMap((a) => a.keys.map((k) => {
        const m = /-(\d+)$/.exec(k.id);
        return m ? Number(m[1]) : 0;
      })),
    );
    if ((state.seq.key || 0) < maxUsed) {
      tx((draft) => {
        draft.seq.key = maxUsed;
      }, { audit: false });
    }
  };

  const submitIssue = () => {
    if (busyIssue) return;
    setBusyIssue(true);
    setIssueErr('');
    try {
      syncKeySeq();
      const res = actions.issueApiKey({ appId: app.id, name: issueName.trim() || undefined });
      if (!res.ok) { setIssueErr(res.error || '发放 API Key 失败'); return; }
      const key = res.data as KeyRec;
      setIssueOpen(false);
      setIssueName('');
      setReveal({ title: 'API Key 已发放 · 仅本次展示完整值', name: key.name, value: key.value, tail: key.tail });
      notify(`API Key 已发放（尾号 ${key.tail}）；完整值仅在本次弹窗展示一次`, 'ok');
    } finally {
      setBusyIssue(false);
    }
  };

  const confirmRotate = () => {
    if (!rotateTarget || busyKey) return;
    setBusyKey(true);
    setKeyErr('');
    try {
      syncKeySeq();
      const res = actions.rotateApiKey({ appId: app.id, keyId: rotateTarget.id });
      if (!res.ok) { setKeyErr(res.error || '轮换 API Key 失败'); return; }
      const key = res.data as KeyRec;
      const oldTail = rotateTarget.tail;
      setRotateTarget(null);
      setReveal({ title: 'API Key 已轮换 · 新 Key 完整值仅本次展示', name: key.name, value: key.value, tail: key.tail });
      notify(`旧 Key（尾号 ${oldTail}）已失效并置为已轮换；新 Key（尾号 ${key.tail}）完整值仅本次展示`, 'ok');
    } finally {
      setBusyKey(false);
    }
  };

  const confirmDisable = () => {
    if (!disableTarget || busyKey) return;
    setBusyKey(true);
    setKeyErr('');
    try {
      const res = actions.disableApiKey({ appId: app.id, keyId: disableTarget.id });
      if (!res.ok) { setKeyErr(res.error || '禁用 API Key 失败'); return; }
      const tail = disableTarget.tail;
      setDisableTarget(null);
      notify(`API Key（尾号 ${tail}）已禁用，调用将返回 KEY_DISABLED`, 'ok');
    } finally {
      setBusyKey(false);
    }
  };

  return (
    <div className="svc-tab-body">
      <div className="svc-tab-toolbar">
        <div>
          <div className="svc-section-title">API Key（尾号展示，完整值仅首次发放/轮换时展示一次）</div>
          <div className="v3-help">网关按 Key 校验：未发放/已禁用/已轮换 Key 调用将返回 KEY_DISABLED 可读原因。{canManage ? '应用负责人可管理本应用 Key。' : ''}</div>
        </div>
        {canManage && (
          <button className="v3-btn primary" data-testid="btn-issue-key" onClick={() => { setIssueName(''); setIssueErr(''); setActionErr(''); setIssueOpen(true); }}>
            <Icon name="plus" size={15} /> 发放 Key
          </button>
        )}
      </div>

      {actionErr && <div className="v3-mt-8"><AlertBar tone="err">{actionErr}</AlertBar></div>}

      <div className="svc-table-wrap v3-mt-12">
        {keys.length === 0 ? (
          <EmptyState
            icon="lock"
            title="尚未发放 API Key"
            desc={canManage ? '发放 API Key 后，应用才能凭 Key 调用已授权模型服务；完整值只在发放时展示一次。' : '当前应用暂无可用 Key，请联系负责人发放。'}
            action={canManage ? <button className="v3-btn primary" data-testid="btn-empty-issue-key" onClick={() => { setIssueName(''); setIssueErr(''); setIssueOpen(true); }}>发放 Key</button> : undefined}
          />
        ) : (
          <table className="v3-table">
            <thead>
              <tr>
                <th>Key 名称</th>
                <th>Key（仅尾号）</th>
                <th>状态</th>
                <th>创建 / 轮换 / 禁用时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} data-testid={`key-row-${k.id}`}>
                  <td><strong>{k.name}</strong><div className="v3-small v3-muted">{k.id}</div></td>
                  <td className="v3-mono">{maskKey(k.prefix, k.tail)}</td>
                  <td>
                    <Tag tone={k.status === 'active' ? 'ok' : k.status === 'disabled' ? 'err' : 'warn'} dot>{keyStatusLabel(k.status)}</Tag>
                  </td>
                  <td className="v3-small">
                    创建 {fmtDateTime(k.createdAt)}
                    {k.rotatedAt ? <div>轮换 {fmtDateTime(k.rotatedAt)}</div> : null}
                    {k.disabledAt ? <div>禁用 {fmtDateTime(k.disabledAt)}</div> : null}
                  </td>
                  <td>
                    {canManage && k.status === 'active' ? (
                      <div className="v3-row-actions">
                        <button className="v3-btn ghost sm" data-testid="btn-rotate-key" onClick={() => { setKeyErr(''); setRotateTarget(k); }}>轮换</button>
                        <button className="v3-btn ghost sm" data-testid="btn-disable-key" onClick={() => { setKeyErr(''); setDisableTarget(k); }}>禁用</button>
                      </div>
                    ) : (
                      <span className="v3-muted v3-small">{k.status === 'active' ? '只读' : k.status === 'rotated' ? '已轮换，不可用' : '已禁用，不可用'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={issueOpen}
        title={`发放 API Key · ${app.id} ${app.name}`}
        onClose={() => { if (!busyIssue) setIssueOpen(false); }}
        width={500}
        testId="issue-key-modal"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setIssueOpen(false)} disabled={busyIssue}>取消</button>
            <LoadingButton className="v3-btn primary" busy={busyIssue} onClick={submitIssue} data-testid="btn-issue-key-confirm">确认发放</LoadingButton>
          </>
        )}
      >
        <Field label="Key 名称（可选）" help="例如：客服生产 Key；留空自动命名为“演示 Key N”。完整 Key 仅发放成功后展示一次。">
          <input className="v3-input" data-testid="issue-key-name" value={issueName} onChange={(e) => setIssueName(e.target.value)} placeholder="留空自动命名" />
        </Field>
        {issueErr && <div className="v3-mt-12"><AlertBar tone="err">{issueErr}</AlertBar></div>}
      </Modal>

      <ConfirmDialog
        open={!!rotateTarget}
        title={`轮换 API Key · ${rotateTarget?.name || ''}`}
        confirmLabel="确认轮换"
        busy={busyKey}
        onCancel={() => { if (!busyKey) setRotateTarget(null); }}
        onConfirm={confirmRotate}
        testId="rotate-key-confirm"
        confirmTestId="btn-rotate-key-confirm"
      >
        {rotateTarget && (
          <>
            <div>确认轮换 Key <strong>{maskKey(rotateTarget.prefix, rotateTarget.tail)}</strong>？</div>
            <div className="v3-mt-8 v3-text-2">旧 Key 立即置为“已轮换”并失效，后续调用将返回 KEY_DISABLED；新 Key 完整值仅展示一次。</div>
            {keyErr && <div className="v3-mt-8"><AlertBar tone="err">{keyErr}</AlertBar></div>}
          </>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!disableTarget}
        title={`禁用 API Key · ${disableTarget?.name || ''}`}
        confirmLabel="确认禁用"
        tone="danger"
        busy={busyKey}
        onCancel={() => { if (!busyKey) setDisableTarget(null); }}
        onConfirm={confirmDisable}
        testId="disable-key-confirm"
        confirmTestId="btn-disable-key-confirm"
      >
        {disableTarget && (
          <>
            <div>确认禁用 Key <strong>{maskKey(disableTarget.prefix, disableTarget.tail)}</strong>？</div>
            <div className="v3-mt-8 v3-text-2">禁用后该 Key 立即失效，调用将返回 KEY_DISABLED；不可恢复，如需继续调用请发放/轮换新 Key。</div>
            {keyErr && <div className="v3-mt-8"><AlertBar tone="err">{keyErr}</AlertBar></div>}
          </>
        )}
      </ConfirmDialog>

      <SecretRevealModal reveal={reveal} onClose={() => setReveal(null)} notify={notify} />
    </div>
  );
}

/* ==================== 用量摘要 Tab ==================== */

function UsageTab({
  app, navigate,
}: {
  app: AppRecord; navigate: (path: string, opts?: { replace?: boolean }) => void;
}) {
  const { state, selectors } = useV3Store();
  const today = selectors.clockDay(state);
  const yesterday = addDays(today, -1);
  const todayFrom = dayStartMs(today);
  const todayTo = parseMs(state.clock);
  const todaySummary = selectors.computeUsageForRange(state, todayFrom, todayTo, { appIds: [app.id] });
  const yesterdaySummary = selectors.computeUsageForRange(state, dayStartMs(yesterday), dayEndMs(yesterday), { appIds: [app.id] });
  const statsToday = selectors.computeRequestStats(state, todayFrom, todayTo, { appIds: [app.id] });
  const rows = [...todaySummary.rows.map((r) => ({ ...r, dayLabel: '今日' })), ...yesterdaySummary.rows.map((r) => ({ ...r, dayLabel: '昨日' }))];

  const rateText = (num: number, den: number) => (den > 0 ? fmtPercent(num / den, 1) : '—');

  return (
    <div className="svc-tab-body">
      <AlertBar tone="info">
        应用只统计用量与质量指标；拒绝事件无用量、不计入成功率分母；零输入无命中率样本。数据范围：仅本应用（{app.id} {app.name}）。
      </AlertBar>

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>今日用量（{today} 00:00 至当前 {state.clock.slice(11, 16)}）</strong>
          <button className="v3-link" data-testid="btn-app-requests" onClick={() => navigate(`/services/requests?appId=${encodeURIComponent(app.id)}`)}>
            查看本应用请求记录 <Icon name="arrow-right" size={14} />
          </button>
        </div>
        <div className="svc-metric-grid v3-mt-8">
          <div className="svc-metric"><div className="svc-metric-label">受理结束</div><div className="svc-metric-value v3-num">{fmtInt(todaySummary.accepted)}</div><div className="svc-metric-sub">成功 {fmtInt(todaySummary.success)} · 失败 {fmtInt(todaySummary.failed)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">入口拒绝</div><div className="svc-metric-value v3-num">{fmtInt(todaySummary.rejected)}</div><div className="svc-metric-sub">无用量，不计成功率分母</div></div>
          <div className="svc-metric"><div className="svc-metric-label">成功率</div><div className="svc-metric-value v3-num">{todaySummary.successRate === null ? '—' : fmtPercent(todaySummary.successRate, 2)}</div><div className="svc-metric-sub">成功 ÷ 已结束受理</div></div>
          <div className="svc-metric"><div className="svc-metric-label">命中率</div><div className="svc-metric-value v3-num">{todaySummary.hitRate === null ? '—' : fmtPercent(todaySummary.hitRate, 1)}</div><div className="svc-metric-sub">{todaySummary.input > 0 ? '命中 ÷ 输入' : '零输入无样本'}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">输入 Token</div><div className="svc-metric-value v3-num">{fmtTokens(todaySummary.input)}</div><div className="svc-metric-sub">{fmtInt(todaySummary.input)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">命中 Token（含在输入内）</div><div className="svc-metric-value v3-num">{fmtTokens(todaySummary.hit)}</div><div className="svc-metric-sub">{fmtInt(todaySummary.hit)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">输出 Token</div><div className="svc-metric-value v3-num">{fmtTokens(todaySummary.output)}</div><div className="svc-metric-sub">{fmtInt(todaySummary.output)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">总产量</div><div className="svc-metric-value v3-num">{fmtTokens(todaySummary.total)}</div><div className="svc-metric-sub">输入 + 输出</div></div>
          <div className="svc-metric"><div className="svc-metric-label">首 Token 均值</div><div className="svc-metric-value v3-num">{fmtMs(statsToday.avgFirstTokenLatencyMs)}</div><div className="svc-metric-sub">样本 {fmtInt(statsToday.firstTokenSamples)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">峰值并发</div><div className="svc-metric-value v3-num">{fmtInt(statsToday.peakConcurrency)}</div><div className="svc-metric-sub">按请求起止区间</div></div>
        </div>
      </div>

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>昨日用量摘要（{yesterday}）</strong>
          <span className="v3-help">昨日来自汇总底稿，已计入汇总，不重复计量。</span>
        </div>
        <div className="svc-metric-grid four v3-mt-8">
          <div className="svc-metric"><div className="svc-metric-label">受理结束</div><div className="svc-metric-value v3-num">{fmtInt(yesterdaySummary.accepted)}</div><div className="svc-metric-sub">成功 {fmtInt(yesterdaySummary.success)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">输入 / 命中 / 输出</div><div className="svc-metric-value v3-num">{fmtTokens(yesterdaySummary.input)} / {fmtTokens(yesterdaySummary.hit)} / {fmtTokens(yesterdaySummary.output)}</div><div className="svc-metric-sub">命中率 {yesterdaySummary.hitRate === null ? '—' : fmtPercent(yesterdaySummary.hitRate, 1)}</div></div>
          <div className="svc-metric"><div className="svc-metric-label">总产量</div><div className="svc-metric-value v3-num">{fmtTokens(yesterdaySummary.total)}</div><div className="svc-metric-sub">输入 + 输出</div></div>
          <div className="svc-metric"><div className="svc-metric-label">成功率</div><div className="svc-metric-value v3-num">{yesterdaySummary.successRate === null ? '—' : fmtPercent(yesterdaySummary.successRate, 2)}</div><div className="svc-metric-sub">拒绝 {fmtInt(yesterdaySummary.rejected)} 条</div></div>
        </div>
      </div>

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>按服务用量明细（今日 / 昨日）</strong>
          <span className="v3-help">仅呈现用量与质量指标。</span>
        </div>
        <div className="svc-table-wrap v3-mt-8">
          {rows.length === 0 ? (
            <EmptyState icon="bar-chart" title="暂无用量记录" desc="今日尚无请求，昨日无汇总样本；完成一次在线体验后，用量会立即出现在这里与请求记录中。" />
          ) : (
            <table className="v3-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>服务</th>
                  <th className="num">受理结束</th>
                  <th className="num">成功</th>
                  <th className="num">输入 Token</th>
                  <th className="num">命中 Token</th>
                  <th className="num">命中率</th>
                  <th className="num">输出 Token</th>
                  <th className="num">总产量</th>
                  <th>来源</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const svc = state.services.find((s) => s.id === r.serviceId);
                  const rowHitRate = r.input > 0 ? r.hit / r.input : null;
                  return (
                    <tr key={`${r.dayLabel}-${r.serviceId}-${i}`} data-testid="usage-row">
                      <td><Tag tone={r.dayLabel === '今日' ? 'brand' : 'ghost'}>{r.dayLabel}</Tag> <span className="v3-small v3-muted">{r.day}</span></td>
                      <td>{r.serviceId} · {svc?.callId || '—'}</td>
                      <td className="num v3-num">{fmtInt(r.accepted)}</td>
                      <td className="num v3-num">{fmtInt(r.success)}</td>
                      <td className="num v3-num" title={fmtInt(r.input)}>{fmtTokens(r.input)}</td>
                      <td className="num v3-num" title={fmtInt(r.hit)}>{fmtTokens(r.hit)}</td>
                      <td className="num v3-num">{rowHitRate === null ? <span className="v3-muted" title="零输入无样本">—</span> : fmtPercent(rowHitRate, 1)}</td>
                      <td className="num v3-num" title={fmtInt(r.output)}>{fmtTokens(r.output)}</td>
                      <td className="num v3-num"><strong>{fmtTokens(r.total)}</strong></td>
                      <td className="v3-small">
                        {r.source === 'aggregate' ? '汇总底稿' : r.source === 'requests' ? '真实请求' : '模拟生成'}
                        {r.simulated && <Tag tone="ghost">模拟</Tag>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

/* ==================== 应用详情抽屉 ==================== */

function AppDetailDrawer({
  appId, initialTab, onClose, navigate, notify,
}: {
  appId: string; initialTab?: string; onClose: () => void;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, identity, actions } = useV3Store();
  const app = state.apps.find((a) => a.id === appId) || null;
  const canManage = app ? canManageApp(state, identity, app.id) : false;
  const canConfigure = canConfigureService(identity);
  const [tab, setTab] = useState(initialTab || 'grants');
  const [busyToggle, setBusyToggle] = useState(false);
  const [confirmToggle, setConfirmToggle] = useState(false);
  const [actionErr, setActionErr] = useState('');

  useEffect(() => {
    setTab(initialTab || 'grants');
    setActionErr('');
    setConfirmToggle(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);

  if (!app) return null;

  const grants = filterGrantsForIdentity(state, identity, state.grants).filter((g) => g.appId === app.id);
  const activeGrants = grants.filter((g) => g.status === 'active');
  const doToggle = () => {
    if (busyToggle || !canConfigure) return;
    setBusyToggle(true);
    setActionErr('');
    try {
      const res = actions.toggleAppStatus({ appId: app.id, enabled: app.status !== 'enabled' });
      if (!res.ok) {
        setActionErr(res.error || '应用启停失败');
        setConfirmToggle(false);
        return;
      }
      notify(app.status === 'enabled' ? `应用 ${app.name} 已停用，后续调用将返回 APP_DISABLED` : `应用 ${app.name} 已启用`, 'ok');
      setConfirmToggle(false);
    } finally {
      setBusyToggle(false);
    }
  };

  const appAuthorized = authorizedServiceIds(state, app.id);
  const allowedServices = filterServicesForIdentity(state, identity, state.services);
  const canTrialApp = identity === 'operator' || allowedServices.some((s) => appAuthorized.includes(s.id));

  const tabs = [
    { key: 'grants', label: '服务授权', count: activeGrants.length },
    { key: 'keys', label: 'API Key', count: app.keys.length },
    { key: 'usage', label: '用量摘要' },
    { key: 'trial', label: '在线体验' },
  ];

  return (
    <Drawer
      open
      title={<span>业务应用详情 <Tag tone="ghost">{app.id}</Tag></span>}
      subtitle={<span>应用只统计用量与质量指标</span>}
      onClose={onClose}
      width={1040}
      testId="app-detail-drawer"
      className="svc-detail-drawer"
    >
      <div className="svc-hero">
        <div className="svc-hero-top">
          <div className="svc-hero-name">
            <span>{app.name}</span>
            <Tag tone={statusTone(app.status)} dot>{appStatusLabel(app.status)}</Tag>
            <Tag tone="ghost">{app.dept}</Tag>
          </div>
          <div className="svc-hero-actions">
            {canConfigure && (
              <button
                className={`v3-btn ${app.status === 'enabled' ? 'ghost' : 'primary'}`}
                data-testid="btn-toggle-app"
                disabled={busyToggle}
                onClick={() => (app.status === 'enabled' ? setConfirmToggle(true) : doToggle())}
              >
                {app.status === 'enabled' ? '停用应用' : '启用应用'}
              </button>
            )}
            <button className="v3-btn primary" data-testid="btn-app-trial" onClick={() => setTab('trial')}>
              <Icon name="play" size={15} /> 在线体验
            </button>
          </div>
        </div>
        <div className="svc-hero-meta">
          <div className="svc-hero-meta-item"><span>负责人</span><strong>{app.owner}</strong></div>
          <div className="svc-hero-meta-item"><span>部门</span><strong>{app.dept}</strong></div>
          <div className="svc-hero-meta-item"><span>生效授权服务</span><strong>{activeGrants.length ? activeGrants.map((g) => g.serviceId).join('、') : '—'}</strong></div>
          <div className="svc-hero-meta-item"><span>API Key</span><strong>{app.keys.length} 个（启用 {app.keys.filter((k) => k.status === 'active').length}）</strong></div>
          <div className="svc-hero-meta-item"><span>说明</span><strong>{app.description || '—'}</strong></div>
        </div>
        {identity === 'appowner' && (
          <div className="svc-scope-inline">
            应用负责人视图：仅可查看本人负责的 {app.id} {app.name}；可管理本应用 API Key、在线体验已授权服务、查看本应用用量与请求记录；不可新增/编辑/撤销授权、配置借用策略或启停应用。
          </div>
        )}
      </div>

      {actionErr && <div className="v3-mt-12" data-testid="app-action-error"><AlertBar tone="err">{actionErr}</AlertBar></div>}

      <div className="svc-detail-tabs">
        <Tabs tabs={tabs} value={tab} onChange={setTab} testIdPrefix="app-tab" />
      </div>

      {tab === 'grants' && <GrantsTab app={app} canManage={canConfigure} notify={notify} />}
      {tab === 'keys' && <KeysTab app={app} canManage={canManage} notify={notify} />}
      {tab === 'usage' && <UsageTab app={app} navigate={navigate} />}
      {tab === 'trial' && (
        <div className="svc-tab-body">
          {!canTrialApp ? (
            <AlertBar tone="warn">该应用当前没有有效服务授权（可能已被撤销或过期），不能在线体验；可查看本应用 API Key、用量与请求记录。</AlertBar>
          ) : (
            <TrialPanel key={app.id} fixedAppId={app.id} navigate={navigate} notify={notify} />
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmToggle}
        title={`停用业务应用 · ${app.name}`}
        confirmLabel="确认停用"
        tone="danger"
        busy={busyToggle}
        onCancel={() => setConfirmToggle(false)}
        onConfirm={doToggle}
        testId="toggle-app-confirm"
        confirmTestId="btn-toggle-app-confirm"
      >
        <div>确认停用应用 <strong>{app.name}（{app.id}）</strong>？</div>
        <div className="v3-mt-8 v3-text-2">停用后该应用的全部 API Key 调用将被拒绝（APP_DISABLED）；授权、Key 与历史请求保留，可随时重新启用。</div>
      </ConfirmDialog>
    </Drawer>
  );
}

/* ==================== P13 列表页 ==================== */

export function AppsPage({ navigate, notify, query }: PageProps) {
  const { state, identity, selectors } = useV3Store();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [newOpen, setNewOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState('grants');
  const queryHandledRef = useRef(false);
  const notifiedRef = useRef('');

  const allVisible = useMemo(() => filterAppsForIdentity(state, identity, state.apps), [state, identity]);

  useEffect(() => {
    if (queryHandledRef.current) return;
    const qid = query.get('id');
    if (!qid) return;
    queryHandledRef.current = true;
    if (allVisible.some((a) => a.id === qid)) {
      setDetailId(qid);
    } else if (state.apps.some((a) => a.id === qid) && identity === 'appowner') {
      const key = `app-${qid}`;
      if (notifiedRef.current !== key) {
        notifiedRef.current = key;
        notify(`无权查看业务应用 ${qid}（仅可访问本人负责的应用），已返回可访问列表。`, 'warn');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    if (!detailId) return;
    if (allVisible.some((a) => a.id === detailId)) return;
    const key = `close-app-${detailId}`;
    if (notifiedRef.current !== key) {
      notifiedRef.current = key;
      notify(`业务应用 ${detailId} 当前不可访问（可能已重置或超出范围），已关闭详情。`, 'warn');
    }
    setDetailId(null);
  }, [detailId, allVisible, notify]);

  const today = selectors.clockDay(state);
  const todayFrom = dayStartMs(today);
  const todayTo = parseMs(state.clock);

  const appStats = useMemo(() => {
    const map: Record<string, { accepted: number; success: number; total: number; rejected: number }> = {};
    for (const a of allVisible) {
      const s = selectors.computeUsageForRange(state, todayFrom, todayTo, { appIds: [a.id] });
      map[a.id] = { accepted: s.accepted, success: s.success, total: s.total, rejected: s.rejected };
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, identity, todayFrom, todayTo]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allVisible.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (!q) return true;
      return [a.id, a.name, a.dept, a.owner, a.description || ''].some((t) => t.toLowerCase().includes(q));
    });
  }, [allVisible, search, statusFilter]);

  useEffect(() => { setPage(1); }, [search, statusFilter]);
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const curPage = Math.min(page, totalPages);
  const rows = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);
  const hasFilter = !!search.trim() || statusFilter !== 'all';

  const openDetail = (id: string, tab?: string) => {
    setDetailTab(tab || 'grants');
    setDetailId(id);
  };

  return (
    <div className="v3-page svc-page" data-testid="page-P13">
      <PageHeader
        title="业务应用"
        subtitle={<span>应用共享与保障授权、API Key、限流与用量摘要；应用只统计用量与质量指标。模拟数据。</span>}
        actions={(
          <>
            {identity === 'appowner' && <Tag tone="info">应用负责人视图</Tag>}
            {identity === 'operator' && (
              <button className="v3-btn primary" data-testid="btn-new-app" onClick={() => setNewOpen(true)}>
                <Icon name="plus" size={16} /> 创建应用
              </button>
            )}
          </>
        )}
      />

      {identity === 'appowner' && (
        <div className="v3-mb-12">
          <AlertBar tone="info">
            当前身份：应用负责人（林晓 · A01 智能客服）。仅展示本人负责的 A01 与本应用用量；可管理本应用 API Key、体验已授权服务、查看本应用请求记录；不可新增/编辑/撤销授权或配置借用/限流。
          </AlertBar>
        </div>
      )}

      <FilterBar
        actions={(
          <>
            {hasFilter && (
              <button className="v3-btn ghost sm" onClick={() => { setSearch(''); setStatusFilter('all'); }}>清除筛选</button>
            )}
            <span className="v3-muted v3-small">共 {filtered.length} 个应用</span>
          </>
        )}
      >
        <input
          className="v3-input"
          data-testid="app-search"
          placeholder="搜索应用名称、部门或负责人"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="v3-select"
          data-testid="app-status-filter"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">全部状态</option>
          <option value="enabled">已启用</option>
          <option value="disabled">已停用</option>
        </select>
      </FilterBar>

      <div className="v3-card">
        <div className="v3-card-b np">
          {allVisible.length === 0 ? (
            <EmptyState
              icon="briefcase"
              title={identity === 'appowner' ? '暂无可访问的业务应用' : '还没有业务应用'}
              desc={identity === 'appowner'
                ? '当前账号未绑定可访问的应用；如有疑问请联系平台运营。'
                : '创建业务应用后，可授权已启用的模型服务、发放 API Key，并通过统一网关发起调用。'}
              action={identity === 'operator' ? <button className="v3-btn primary" data-testid="btn-empty-new-app" onClick={() => setNewOpen(true)}>创建应用</button> : undefined}
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合条件的业务应用"
              desc="当前筛选或搜索条件未匹配到应用，可清除条件查看全部。"
              action={<button className="v3-btn" onClick={() => { setSearch(''); setStatusFilter('all'); }}>清除筛选</button>}
            />
          ) : (
            <>
              <div className="v3-table-wrap">
              <table className="v3-table svc-list-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>部门</th>
                    <th>负责人</th>
                    <th className="num">服务数</th>
                    <th className="num">今日调用量</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => {
                    const grants = filterGrantsForIdentity(state, identity, state.grants).filter((g) => g.appId === a.id && g.status === 'active');
                    const st = appStats[a.id] || { accepted: 0, success: 0, total: 0, rejected: 0 };
                    const canTrial = identity === 'operator' || grants.some((g) => canTrialService(state, identity, g.serviceId));
                    return (
                      <tr
                        key={a.id}
                        data-testid={`app-row-${a.id}`}
                        className="svc-click-row"
                        onClick={() => openDetail(a.id)}
                      >
                        <td>
                          <button className="v3-link svc-name-link" onClick={(e) => { e.stopPropagation(); openDetail(a.id); }}>
                            {a.name}
                          </button>
                          <div className="v3-small v3-muted">{a.id} · {a.description || '—'}</div>
                        </td>
                        <td>{a.dept}</td>
                        <td>{a.owner}</td>
                        <td className="num v3-num"><strong>{grants.length}</strong></td>
                        <td className="num v3-num">
                          <strong>{fmtInt(st.accepted)} 次</strong>
                          <div className="v3-small v3-muted">产量 {fmtTokens(st.total)}{st.rejected > 0 ? ` · 拒绝 ${st.rejected}` : ''}</div>
                        </td>
                        <td><Tag tone={statusTone(a.status)} dot>{appStatusLabel(a.status)}</Tag></td>
                        <td>
                          <div className="v3-row-actions">
                            <button className="v3-btn ghost sm" onClick={(e) => { e.stopPropagation(); openDetail(a.id); }}>详情</button>
                            {canTrial && (
                              <button className="v3-btn ghost sm" data-testid="btn-app-row-detail-trial" onClick={(e) => { e.stopPropagation(); openDetail(a.id, 'trial'); }}>在线体验</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
              <div className="svc-pagination-wrap">
                <Pagination page={curPage} totalPages={totalPages} total={filtered.length} onChange={setPage} />
              </div>
            </>
          )}
        </div>
      </div>

      {detailId && allVisible.some((a) => a.id === detailId) && (
        <AppDetailDrawer
          appId={detailId}
          initialTab={detailTab}
          onClose={() => setDetailId(null)}
          navigate={navigate}
          notify={notify}
        />
      )}

      <NewAppModal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(app) => {
          setNewOpen(false);
          setDetailTab('grants');
          setDetailId(app.id);
        }}
        notify={notify}
      />
    </div>
  );
}