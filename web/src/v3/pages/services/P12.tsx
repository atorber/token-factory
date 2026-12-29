import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import {
  borrowerDeptOf, deptOfGrant, deptOfGuarantee, labelStatus, lenderDeptOf, useV3Store,
} from '../../mock';
import type { PolicyType, RoutingPolicy, ServiceRecord } from '../../mock';
import {
  canConfigureService, canTrialService, deptScopeIds, filterGrantsForIdentity,
  filterServicesForIdentity, scopeHint,
} from '../../permissions';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton,
  Modal, PageHeader, Pagination, Tabs, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtPercent } from '../../format';
import {
  POLICY_DESCS, POLICY_LABELS, copyText, findActiveGuarantee, fmtDateRange, fmtDateTime,
  Field, grantModeLabel, lineBindCheck, lineChipLabel, lineModelText,
  policyLabel, serviceImageInfo, serviceModelShort, serviceModelText, serviceStatusLabel,
  statusTone, syncSeqCounter,
} from './shared';
import { TrialPanel } from './TrialPanel';

/* ==================== 新建服务 ==================== */

function NewServiceModal({
  open, onClose, onCreated, notify,
}: {
  open: boolean; onClose: () => void; onCreated: (svc: ServiceRecord) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions, selectors, tx } = useV3Store();
  const [displayName, setDisplayName] = useState('');
  const [callId, setCallId] = useState('');
  const [modelId, setModelId] = useState('');
  const [versionId, setVersionId] = useState('');
  const [description, setDescription] = useState('');
  const [lineSel, setLineSel] = useState<string[]>([]);
  const [formErr, setFormErr] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const m = state.models[0];
    const v = m?.versions.find((x) => x.status === 'valid') || m?.versions[0];
    setDisplayName('');
    setCallId('');
    setModelId(m?.id || '');
    setVersionId(v?.id || '');
    setDescription('');
    setLineSel([]);
    setFormErr('');
    setSubmitted(false);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const model = state.models.find((m) => m.id === modelId);
  const versions = model?.versions || [];
  const callTrim = callId.trim();
  const callErr = !callTrim
    ? '请填写调用标识'
    : /[A-Z]/.test(callTrim) || !/^[a-z0-9][a-z0-9._-]*$/.test(callTrim)
      ? '调用标识仅支持小写字母、数字、点、下划线与连字符（必须小写）'
      : state.services.some((s) => s.callId === callTrim)
        ? `调用标识 ${callTrim} 已被占用，请更换`
        : '';
  const candidateLines = state.lines.filter((l) => l.modelId === modelId && l.versionId === versionId);
  const eligibleLines = candidateLines.filter(
    (l) => l.status === 'running' && !selectors.lineFaultInfo(state, l).faulted && !l.serviceId,
  );

  const toggleLine = (id: string) => {
    setLineSel((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submit = () => {
    if (busy) return;
    setSubmitted(true);
    if (callErr) { setFormErr(callErr); return; }
    if (!modelId || !versionId) { setFormErr('请选择模型与模型版本'); return; }
    setBusy(true);
    setFormErr('');
    try {
      syncSeqCounter(state, tx, 'service', state.services.map((x) => x.id), /^S(\d+)$/);
      const res = actions.createService({
        name: callTrim,
        displayName: displayName.trim() || `${model?.name || modelId} 推理服务`,
        callId: callTrim,
        modelId,
        versionId,
        description: description.trim(),
        lineIds: lineSel,
      });
      if (!res.ok) {
        setFormErr(res.error || '创建模型服务失败');
        return;
      }
      const svc = res.data as ServiceRecord;
      notify(`模型服务「${svc.displayName}」已创建（草稿，策略 v1 按产能分配）`, 'ok');
      onCreated(svc);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="新建模型服务"
      onClose={() => { if (!busy) onClose(); }}
      width={640}
      testId="new-service-modal"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={busy} data-testid="btn-new-service-cancel">取消</button>
          <LoadingButton className="v3-btn primary" busy={busy} onClick={submit} data-testid="btn-create-service-submit">创建服务</LoadingButton>
        </>
      )}
    >
      <div className="v3-form-grid">
        <Field label="服务显示名称" full help="留空则默认使用「模型名 + 推理服务」">
          <input
            className="v3-input"
            data-testid="new-service-displayname"
            value={displayName}
            placeholder="例如：Qwen3-32B 推理服务"
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </Field>
        <Field
          label="调用标识"
          required
          full
          help="小写字母、数字、点、下划线与连字符，全局唯一；调用地址 mock://gateway/v1/{调用标识}"
          error={submitted || callId ? callErr || undefined : undefined}
        >
          <input
            className="v3-input v3-mono"
            data-testid="new-service-callid"
            value={callId}
            placeholder="例如：qwen3-32b-v2"
            onChange={(e) => setCallId(e.target.value)}
          />
        </Field>
        <Field label="模型" required>
          <select
            className="v3-select"
            data-testid="new-service-model"
            value={modelId}
            onChange={(e) => {
              const nextId = e.target.value;
              const m = state.models.find((x) => x.id === nextId);
              const v = m?.versions.find((x) => x.status === 'valid') || m?.versions[0];
              setModelId(nextId);
              setVersionId(v?.id || '');
              setLineSel([]);
            }}
          >
            {state.models.length === 0 && <option value="">暂无模型，请先在模型仓库登记</option>}
            {state.models.map((m) => (
              <option key={m.id} value={m.id}>{m.id} · {m.name}（{m.provider}）</option>
            ))}
          </select>
        </Field>
        <Field label="模型版本" required help="一个模型服务固定一个模型版本，仅同版本产线可绑定">
          <select
            className="v3-select"
            data-testid="new-service-version"
            value={versionId}
            onChange={(e) => { setVersionId(e.target.value); setLineSel([]); }}
          >
            {versions.length === 0 && <option value="">暂无版本</option>}
            {versions.map((v) => (
              <option key={v.id} value={v.id}>{v.version} · {labelStatus(v.status)} · {v.precision}</option>
            ))}
          </select>
        </Field>
        <Field label="说明" full>
          <input
            className="v3-input"
            data-testid="new-service-desc"
            value={description}
            placeholder="可选：服务用途说明"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <div className="v3-field full">
          <div className="v3-label">绑定产线（可选，仅列出同模型版本、运行中且可绑定的产线）</div>
          {eligibleLines.length === 0 ? (
            <div className="svc-note">
              {candidateLines.length === 0
                ? '该模型版本下暂无产线；可先创建草稿服务，待产线部署后再绑定。'
                : '该模型版本下的产线当前均为非运行、故障或已绑定其他服务，暂不可绑定；可先创建草稿服务。'}
            </div>
          ) : (
            <div className="svc-check-list">
              {eligibleLines.map((l) => (
                <label key={l.id} className="v3-checkbox-row svc-check-item">
                  <input
                    type="checkbox"
                    data-testid={`new-service-line-${l.id}`}
                    checked={lineSel.includes(l.id)}
                    onChange={() => toggleLine(l.id)}
                  />
                  <span>
                    <strong>{l.id}</strong> · {lineChipLabel(state, l)} · {l.recipeId} · 可用
                    {' '}
                    {fmtInt(selectors.computeLineCapacity(state, l.id).availableInput)} / {fmtInt(selectors.computeLineCapacity(state, l.id).availableOutput)} Token/s
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
      {formErr && <div className="v3-mt-12"><AlertBar tone="err">{formErr}</AlertBar></div>}
    </Modal>
  );
}

/* ==================== 关联产线 Tab ==================== */

function LinesTab({ svc, canConfigure, notify }: { svc: ServiceRecord; canConfigure: boolean; notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void }) {
  const { state, actions, selectors } = useV3Store();
  const [bindLineId, setBindLineId] = useState('');
  const [busyBind, setBusyBind] = useState(false);
  const [error, setError] = useState('');
  const [pendingUnbind, setPendingUnbind] = useState<string | null>(null);
  const [busyUnbind, setBusyUnbind] = useState(false);

  const unboundLines = state.lines.filter((l) => !svc.lineIds.includes(l.id));
  useEffect(() => {
    if (!unboundLines.some((l) => l.id === bindLineId)) setBindLineId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.lines.length, svc.lineIds.join(',')]);

  const selectedLine = state.lines.find((l) => l.id === bindLineId);
  const selectedCheck = selectedLine ? lineBindCheck(state, svc, selectedLine) : null;
  const cap = selectors.computeServiceCapacity(state, svc.id);

  const doBind = () => {
    if (busyBind || !bindLineId) return;
    setBusyBind(true);
    setError('');
    try {
      const res = actions.bindServiceLine({ serviceId: svc.id, lineId: bindLineId });
      if (!res.ok) {
        setError(res.error || '绑定失败');
        return;
      }
      notify(`产线 ${bindLineId} 已绑定到服务 ${svc.callId}，同模型版本健康产线已更新`, 'ok');
      setBindLineId('');
    } finally {
      setBusyBind(false);
    }
  };

  const doUnbind = () => {
    if (!pendingUnbind || busyUnbind) return;
    setBusyUnbind(true);
    setError('');
    try {
      const res = actions.unbindServiceLine({ serviceId: svc.id, lineId: pendingUnbind });
      if (!res.ok) {
        setError(res.error || '摘除失败');
        setPendingUnbind(null);
        return;
      }
      notify(`已从服务 ${svc.callId} 摘除产线 ${pendingUnbind}；历史请求保留原产线记录`, 'ok');
      setPendingUnbind(null);
    } finally {
      setBusyUnbind(false);
    }
  };

  return (
    <div className="svc-tab-body">
      <AlertBar tone="info">
        绑定准入：同模型版本（{serviceModelShort(state, svc)}）、运行中且健康、未绑定其他服务；同一时刻一条产线至多归属一个模型服务，绑定/摘除写入成本归属时间切段。
      </AlertBar>

      {error && <div className="v3-mt-12" data-testid="bind-line-error"><AlertBar tone="err">{error}</AlertBar></div>}

      <div className="svc-table-wrap v3-mt-12">
        {svc.lineIds.length === 0 ? (
          <EmptyState icon="route" title="尚未绑定产线" desc="绑定同模型版本的运行中产线后，服务才可用于网关路由与发布。" />
        ) : (
          <table className="v3-table">
            <thead>
              <tr>
                <th>产线</th>
                <th>机型</th>
                <th>配方 / 模型版本</th>
                <th>状态</th>
                <th>端点健康</th>
                <th className="num">可用输入 / 输出（Token/s）</th>
                {canConfigure && <th>操作</th>}
              </tr>
            </thead>
            <tbody>
              {svc.lineIds.map((lid) => {
                const line = state.lines.find((l) => l.id === lid);
                const lc = cap.lines.find((x) => x.lineId === lid) || selectors.computeLineCapacity(state, lid);
                if (!line) return null;
                const endpointOk = lc.endpointHealthy;
                return (
                  <tr key={lid} data-testid={`bound-line-${lid}`}>
                    <td><strong>{line.id}</strong> <span className="v3-muted">{line.name !== line.id ? line.name : ''}</span></td>
                    <td>{lineChipLabel(state, line)}</td>
                    <td>{line.recipeId} · {lineModelText(state, line)}</td>
                    <td>
                      <Tag tone={statusTone(line.status)} dot>{labelStatus(line.status)}</Tag>
                      {lc.reason && !lc.schedulable && <div className="v3-small v3-text-warn">{lc.reason}</div>}
                    </td>
                    <td>
                      {endpointOk && lc.schedulable
                        ? <Tag tone="ok" dot>正常</Tag>
                        : <Tag tone="err" dot>{endpointOk ? '不可调度' : '端点异常（排除）'}</Tag>}
                      {!endpointOk && <div className="v3-small v3-text-err">网关已将该端点从候选中剔除</div>}
                    </td>
                    <td className="num v3-num">{fmtInt(lc.availableInput)} / {fmtInt(lc.availableOutput)}</td>
                    {canConfigure && (
                      <td>
                        <button className="v3-btn ghost sm" data-testid="btn-unbind-line" onClick={() => setPendingUnbind(lid)}>摘除</button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {canConfigure && (
        <div className="svc-card v3-mt-12">
          <div className="svc-card-title-row">
            <strong>绑定新产线</strong>
            <span className="v3-help">选择产线后点击绑定；不满足条件时网关动作会返回具体失败原因。</span>
          </div>
          {unboundLines.length === 0 ? (
            <div className="svc-note">所有产线均已绑定到当前服务。</div>
          ) : (
            <>
              <div className="svc-inline-form">
                <select
                  className="v3-select"
                  data-testid="bind-line-select"
                  value={bindLineId}
                  onChange={(e) => { setBindLineId(e.target.value); setError(''); }}
                >
                  <option value="">选择要绑定的产线</option>
                  {unboundLines.map((l) => {
                    const chk = lineBindCheck(state, svc, l);
                    return (
                      <option key={l.id} value={l.id}>
                        {l.id} · {lineModelText(state, l)} · {labelStatus(l.status)} · {l.serviceId ? `已绑 ${l.serviceId}` : chk.reason}
                      </option>
                    );
                  })}
                </select>
                <LoadingButton
                  className="v3-btn primary"
                  busy={busyBind}
                  disabled={!bindLineId}
                  onClick={doBind}
                  data-testid="btn-bind-line"
                >
                  绑定产线
                </LoadingButton>
              </div>
              {selectedLine && selectedCheck && (
                <div className={selectedCheck.ok ? 'svc-note ok' : 'svc-note warn'}>
                  {selectedCheck.ok ? '校验通过：' : '当前不可绑定：'}{selectedCheck.reason}
                </div>
              )}
            </>
          )}
          <div className="svc-candidate-list v3-mt-8">
            {state.lines.map((l) => {
              const chk = lineBindCheck(state, svc, l);
              const isBound = svc.lineIds.includes(l.id);
              return (
                <div key={l.id} className="svc-candidate-row">
                  <span className="v3-mono">{l.id}</span>
                  <span>{lineModelText(state, l)}</span>
                  <span>{labelStatus(l.status)}</span>
                  <span className={isBound ? 'v3-text-ok' : chk.ok ? 'v3-text-ok' : 'v3-text-err'}>
                    {isBound ? '已绑定当前服务' : chk.ok ? '可绑定' : chk.reason}
                  </span>
                </div>
              );
            })}
            {state.lines.length === 0 && <div className="v3-muted v3-small">当前工厂暂无产线，请先在生产线页面创建并部署。</div>}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!pendingUnbind}
        title={`摘除产线 ${pendingUnbind || ''}`}
        confirmLabel="确认摘除"
        tone="danger"
        busy={busyUnbind}
        onCancel={() => setPendingUnbind(null)}
        onConfirm={doUnbind}
        testId="unbind-line-confirm"
        confirmTestId="btn-unbind-line-confirm"
      >
        <div>确认将产线 <strong>{pendingUnbind}</strong> 从服务 <strong>{svc.callId}</strong> 摘除？</div>
        <div className="v3-mt-8 v3-text-2">
          摘除后该产线不再承载服务流量并写入绑定时间切段；关联保障可能需要平台运营关注，历史请求保留原产线记录。
        </div>
      </ConfirmDialog>
    </div>
  );
}

/* ==================== 调度策略 Tab ==================== */

interface DrillRow {
  index: number; requestNo: string; requestId: string; lineId: string | null;
  status: string; rejectCode?: string | null; rejectReason?: string | null;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function PolicyTab({
  svc, canConfigure, navigate, notify,
}: {
  svc: ServiceRecord; canConfigure: boolean;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, actions, selectors } = useV3Store();
  const [draftType, setDraftType] = useState<PolicyType>(svc.policy.type);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [pinnedLineId, setPinnedLineId] = useState<string>(svc.policy.pinnedLineId || svc.lineIds[0] || '');
  const [busySave, setBusySave] = useState(false);
  const [policyErr, setPolicyErr] = useState('');
  const [policyOk, setPolicyOk] = useState('');
  const [drillN, setDrillN] = useState('9');
  const [drillBusy, setDrillBusy] = useState(false);
  const [drillErr, setDrillErr] = useState('');
  const [drillRows, setDrillRows] = useState<DrillRow[]>([]);
  const [drillSummary, setDrillSummary] = useState('');

  // 切换到另一服务或保存后（版本+1）重置草稿为已保存策略
  useEffect(() => {
    setDraftType(svc.policy.type);
    const w: Record<string, string> = {};
    for (const lid of svc.lineIds) w[lid] = String(svc.policy.weights?.[lid] ?? 1);
    setWeights(w);
    setPinnedLineId(svc.policy.pinnedLineId || svc.lineIds[0] || '');
    setPolicyErr('');
    setPolicyOk('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.id, svc.policy.version]);

  // 绑定/摘除产线后补齐/清理权重字段
  useEffect(() => {
    setWeights((prev) => {
      const next: Record<string, string> = {};
      let changed = false;
      for (const lid of svc.lineIds) {
        next[lid] = prev[lid] ?? '1';
        if (!(lid in prev)) changed = true;
      }
      for (const lid of Object.keys(prev)) if (!svc.lineIds.includes(lid)) changed = true;
      return changed ? next : prev;
    });
    if (pinnedLineId && !svc.lineIds.includes(pinnedLineId)) setPinnedLineId(svc.lineIds[0] || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.lineIds.join(',')]);

  const numericWeights = useMemo(() => {
    const out: Record<string, number> = {};
    for (const lid of svc.lineIds) {
      const raw = weights[lid];
      const n = raw === undefined || raw === '' ? 0 : Number(raw);
      out[lid] = Number.isFinite(n) ? n : 0;
    }
    return out;
  }, [weights, svc.lineIds]);

  const draftPolicy: Partial<RoutingPolicy> = useMemo(() => ({
    type: draftType,
    weights: draftType === 'weighted' ? numericWeights : {},
    pinnedLineId: draftType === 'pinned' ? (pinnedLineId || null) : null,
  }), [draftType, numericWeights, pinnedLineId]);

  const preview = selectors.previewPolicy(state, svc.id, draftPolicy);
  const ratios = useMemo(() => {
    const good = preview.rows.filter((r) => r.healthy && Number.isInteger(r.weight) && r.weight > 0);
    if (!good.length) return '';
    const g = good.reduce((acc, r) => gcd(acc, r.weight), good[0].weight);
    return good.map((r) => `${r.lineId} ${r.weight / g}`).join(' : ');
  }, [preview]);

  const savedMatchesDraft = useMemo(() => {
    if (draftType !== svc.policy.type) return false;
    if (draftType === 'weighted') {
      return svc.lineIds.every((lid) => svc.policy.weights?.[lid] === numericWeights[lid]) && svc.policy.weights?.constructor === Object;
    }
    if (draftType === 'pinned') return (svc.policy.pinnedLineId || null) === (pinnedLineId || null);
    return true;
  }, [draftType, numericWeights, pinnedLineId, svc]);

  const history = state.policyVersions
    .filter((p) => p.serviceId === svc.id)
    .slice()
    .sort((a, b) => b.version - a.version);

  const doPreview = () => {
    const parts = preview.rows.map((r) => `${r.lineId} ${r.percentLabel}`);
    if (preview.warnings.length) {
      notify(`策略预览提示：${preview.warnings.join('；')}`, 'warn');
    } else {
      notify(`预计流量：${parts.join(' / ') || '无可用产线'}（未保存，不落库）`);
    }
  };

  const doSave = () => {
    if (!canConfigure || busySave) return;
    setBusySave(true);
    setPolicyErr('');
    setPolicyOk('');
    try {
      const res = actions.setServicePolicy({ serviceId: svc.id, policy: draftPolicy });
      if (!res.ok) {
        setPolicyErr(res.error || '保存调度策略失败');
        return;
      }
      const saved = res.data as { policy: RoutingPolicy };
      const msg = `策略已保存：${POLICY_LABELS[saved.policy.type]}，版本 v${saved.policy.version}（新请求立即生效，历史请求保留原策略版本）`;
      setPolicyOk(msg);
      notify(msg, 'ok');
    } finally {
      setBusySave(false);
    }
  };

  const runDrill = () => {
    if (!canConfigure || drillBusy) return;
    setDrillErr('');
    setDrillSummary('');
    const n = Math.floor(Number(drillN));
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      setDrillErr('演练次数 N 须为 1–50 的正整数');
      return;
    }
    if (svc.lineIds.length === 0) {
      setDrillErr('服务尚未绑定任何产线，无法演练');
      return;
    }
    setDrillBusy(true);
    setDrillRows([]);
    const sample = state.config.sampleRequest;
    const base = `DRILL-${Date.now().toString(36).toUpperCase()}`;
    const rows: DrillRow[] = [];
    const errs: string[] = [];
    let rejected = 0;
    for (let i = 1; i <= n; i += 1) {
      const requestNo = `${base}-${String(i).padStart(2, '0')}`;
      const res = actions.simulateCall({
        serviceId: svc.id,
        requestNo,
        prompt: `[策略演练] 第 ${i}/${n} 个样例请求`,
        inputTokens: sample.inputTokens,
        hitTokens: sample.hitTokens,
        outputTokens: sample.outputTokens,
        streaming: false,
      });
      if (!res.ok) {
        errs.push(res.error || '模拟请求失败');
        continue;
      }
      const req = res.data.request;
      if (req.status === 'rejected') rejected += 1;
      rows.push({
        index: i, requestNo, requestId: req.id, lineId: req.lineId,
        status: req.status, rejectCode: req.rejectCode, rejectReason: req.rejectReason,
      });
    }
    const counts: Record<string, number> = {};
    for (const r of rows) {
      const key = r.lineId || '未路由';
      counts[key] = (counts[key] || 0) + 1;
    }
    const successRows = rows.filter((r) => !!r.lineId).length;
    const summaryParts = Object.entries(counts).map(([k, v]) => `${k} ${v} 次${successRows > 0 ? `（${((v / successRows) * 100).toFixed(2)}%）` : ''}`);
    const savedPolicyType = POLICY_LABELS[svc.policy.type];
    const summary = `已按已保存策略 v${svc.policy.version}（${savedPolicyType}）模拟发送 ${n} 次：${summaryParts.join(' / ') || '无结果'}${rejected ? `，其中 ${rejected} 次被拒绝` : ''}。`;
    setDrillRows(rows);
    setDrillSummary(summary);
    setDrillErr(errs[0] || '');
    setDrillBusy(false);
  };

  return (
    <div className="svc-tab-body">
      <div className="svc-policy-card">
        <div className="svc-policy-head">
          <div>
            <div className="svc-section-title">流量分配</div>
            <div className="v3-help">
              当前策略版本 <Tag tone="brand">v{svc.policy.version}</Tag> · {policyLabel(svc.policy)}
              {svc.policy.updatedAt ? ` · 更新于 ${fmtDateTime(svc.policy.updatedAt)}` : ''}
            </div>
          </div>
          <div className="svc-policy-type-field">
            <label className="v3-label" htmlFor="policy-type-select">调度策略</label>
            <select
              id="policy-type-select"
              className="v3-select"
              data-testid="policy-type-select"
              value={draftType}
              disabled={!canConfigure}
              onChange={(e) => { setDraftType(e.target.value as PolicyType); setPolicyErr(''); setPolicyOk(''); }}
            >
              {(Object.keys(POLICY_LABELS) as PolicyType[]).map((t) => (
                <option key={t} value={t}>{POLICY_LABELS[t]}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="svc-policy-desc v3-help">{POLICY_DESCS[draftType]}。样例请求输入 : 输出 = {fmtInt(state.config.sampleRequest.inputTokens)} : {fmtInt(state.config.sampleRequest.outputTokens)}（5 : 1）。</div>

        {draftType === 'weighted' && (
          <div className="svc-weight-editor v3-mt-12">
            <div className="svc-weight-title">产线权重（须为正整数）</div>
            <div className="svc-weight-grid">
              {svc.lineIds.length === 0 && <span className="v3-muted">尚未绑定产线，无法配置权重</span>}
              {svc.lineIds.map((lid) => (
                <div key={lid} className="svc-weight-item">
                  <label className="v3-label" htmlFor={`weight-${lid}`}>{lid} 权重</label>
                  <input
                    id={`weight-${lid}`}
                    type="number"
                    min={1}
                    step={1}
                    className="v3-input"
                    data-testid={`weight-input-${lid}`}
                    value={weights[lid] ?? ''}
                    disabled={!canConfigure}
                    onChange={(e) => { setWeights((prev) => ({ ...prev, [lid]: e.target.value })); setPolicyErr(''); setPolicyOk(''); }}
                  />
                </div>
              ))}
            </div>
            <div className="svc-note v3-mt-8">
              归一比例：{ratios ? `${ratios}（${preview.rows.filter((r) => r.proportion > 0).map((r) => `${r.lineId} ${r.percentLabel}`).join(' / ')}）` : '—（请填写正整数权重）'}
            </div>
          </div>
        )}

        {draftType === 'pinned' && (
          <div className="svc-pinned-editor v3-mt-12">
            <Field label="指定目标产线" help="仅可固定到当前服务已绑定的产线；目标不可用时请求将明确失败并提示修改选择。">
              <select
                className="v3-select"
                data-testid="policy-pinned-line-select"
                value={pinnedLineId}
                disabled={!canConfigure}
                onChange={(e) => { setPinnedLineId(e.target.value); setPolicyErr(''); }}
              >
                {svc.lineIds.length === 0 && <option value="">尚未绑定产线</option>}
                {svc.lineIds.map((lid) => {
                  const row = preview.rows.find((r) => r.lineId === lid);
                  return (
                    <option key={lid} value={lid}>
                      {lid} · {row?.healthy ? '健康' : (row?.reason || '不可用')}
                    </option>
                  );
                })}
              </select>
            </Field>
          </div>
        )}

        <div className="svc-policy-bar v3-mt-16" aria-label="预计流量比例">
          {preview.rows.filter((r) => r.proportion > 0).map((r, i) => (
            <div
              key={r.lineId}
              className="svc-policy-seg"
              style={{ flexBasis: `${r.proportion * 100}%`, background: ['#2f6bff', '#14b8a6', '#f59e0b', '#7c5cff', '#ef4444'][i % 5] }}
              title={`${r.lineId} · ${r.percentLabel}`}
            >
              {r.proportion >= 0.1 ? r.percentLabel : ''}
            </div>
          ))}
          {preview.rows.every((r) => r.proportion <= 0) && (
            <div className="svc-policy-seg empty">暂无可用流量（无健康端点）</div>
          )}
        </div>

        <div className="svc-table-wrap v3-mt-12">
          <table className="v3-table">
            <thead>
              <tr>
                <th>产线</th>
                <th>机型</th>
                <th className="num">可用输入吞吐（Token/s）</th>
                <th className="num">可用输出吞吐（Token/s）</th>
                <th>健康状态</th>
                <th className="num">权重</th>
                <th className="num">预计流量</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.length === 0 && (
                <tr><td colSpan={7}><span className="v3-muted">服务尚未绑定产线，暂无流量分配预览。</span></td></tr>
              )}
              {preview.rows.map((r) => (
                <tr key={r.lineId} data-testid={`policy-row-${r.lineId}`}>
                  <td><strong>{r.lineId}</strong></td>
                  <td>{r.chipLabel || '—'}</td>
                  <td className="num v3-num">{fmtInt(r.availableInput)}</td>
                  <td className="num v3-num">{fmtInt(r.availableOutput)}</td>
                  <td>
                    {r.healthy
                      ? <Tag tone="ok" dot>正常</Tag>
                      : <span className="v3-text-err"><Tag tone="err" dot>不可用</Tag>{r.reason ? ` ${r.reason}` : ''}</span>}
                  </td>
                  <td className="num v3-num">{draftType === 'weighted' && r.healthy ? (Number.isInteger(r.weight) ? r.weight : '—') : '—'}</td>
                  <td className="num v3-num strong">{r.percentLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {preview.warnings.length > 0 && (
          <div className="v3-mt-12" data-testid="policy-warnings">
            <AlertBar tone="warn">
              {preview.warnings.map((w, i) => <div key={i}>{w}</div>)}
            </AlertBar>
          </div>
        )}

        {policyErr && <div className="v3-mt-12" data-testid="policy-error"><AlertBar tone="err">{policyErr}</AlertBar></div>}
        {policyOk && <div className="v3-mt-12" data-testid="policy-ok"><AlertBar tone="ok">{policyOk}</AlertBar></div>}

        <div className="svc-policy-actions">
          <button className="v3-btn" onClick={doPreview} data-testid="btn-policy-preview">预览影响</button>
          {canConfigure ? (
            <LoadingButton
              className="v3-btn primary"
              busy={busySave}
              disabled={svc.status === 'disabled'}
              onClick={doSave}
              data-testid="btn-policy-save"
            >
              保存策略
            </LoadingButton>
          ) : (
            <Tag tone="info">只读：部门负责人不可修改策略</Tag>
          )}
        </div>
        {canConfigure && svc.status === 'disabled' && (
          <div className="v3-help v3-mt-4">服务已停用，无法保存策略；请先启用服务。</div>
        )}
        {canConfigure && !savedMatchesDraft && (
          <div className="v3-help v3-mt-4">草稿尚未保存；保存后策略版本将 +1，新请求立即使用新策略，历史请求保留原版本。</div>
        )}
      </div>

      {canConfigure ? (
        <div className="svc-card v3-mt-12" data-testid="policy-drill">
          <div className="svc-card-title-row">
            <strong>策略演练辅助</strong>
            <Tag tone="ghost">模拟</Tag>
          </div>
          <div className="v3-help">
            按<strong>当前已保存策略 v{svc.policy.version}（{POLICY_LABELS[svc.policy.type]}）</strong>连续发送 N 个样例请求（输入 {fmtInt(state.config.sampleRequest.inputTokens)} / 命中 {fmtInt(state.config.sampleRequest.hitTokens)} / 输出 {fmtInt(state.config.sampleRequest.outputTokens)}），不调用真实后端；结果会写入请求记录（请求号 DRILL-*，标注演练）。建议：轮询 4 次验证 2:2，加权 3:1 用 4 次验证完整周期 3:1，按产能 9 次验证 5:4。
          </div>
          {!savedMatchesDraft && (
            <div className="v3-mt-8"><AlertBar tone="warn">策略草稿尚未保存：演练使用已保存策略 v{svc.policy.version}，请先保存策略再演练。</AlertBar></div>
          )}
          <div className="svc-drill-form v3-mt-12">
            <Field label="发送次数 N">
              <input
                type="number"
                min={1}
                max={50}
                className="v3-input"
                data-testid="drill-count"
                value={drillN}
                onChange={(e) => setDrillN(e.target.value)}
              />
            </Field>
            <div className="svc-drill-presets">
              {[4, 9, 3].map((n) => (
                <button key={n} type="button" className={`v3-btn sm ${drillN === String(n) ? 'primary' : 'ghost'}`} onClick={() => setDrillN(String(n))}>{n} 次</button>
              ))}
            </div>
            <Field label="调用方式" help="直连按当前模型服务调用（不传接入主体/凭据）；部门缺省记为“平台演示”。演练请求写入请求记录。">
              <select className="v3-select" data-testid="drill-mode-select" value="service" onChange={() => {}} aria-label="调用方式">
                <option value="service">按模型服务直连（部门：平台演示）</option>
              </select>
            </Field>
            <LoadingButton
              className="v3-btn primary"
              busy={drillBusy}
              disabled={svc.lineIds.length === 0}
              onClick={runDrill}
              data-testid="btn-policy-drill"
            >
              连续发送 {drillN || 'N'} 个样例请求
            </LoadingButton>
          </div>
          {drillErr && <div className="v3-mt-12" data-testid="drill-error"><AlertBar tone="err">{drillErr}</AlertBar></div>}
          {drillSummary && (
            <div className="v3-mt-12" data-testid="drill-summary">
              <AlertBar tone="ok">
                <div>{drillSummary}</div>
                <div className="v3-small v3-mt-4">口径：同输入输出比（5:1）下，轮询 4 次 = 2:2；加权 3:1 完整周期（4 次）= 3:1；按产能 9 次 = 5:4；指定产线不可用时明确失败。以上为模拟演练结果，不调用真实后端。</div>
              </AlertBar>
            </div>
          )}
          {drillRows.length > 0 && (
            <div className="svc-table-wrap v3-mt-12">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th>序号</th>
                    <th>请求号</th>
                    <th>结果</th>
                    <th>实际产线</th>
                    <th>说明</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {drillRows.map((r) => (
                    <tr key={r.requestNo} data-testid="drill-row">
                      <td>{r.index}</td>
                      <td className="mono">{r.requestNo}</td>
                      <td>
                        {r.status === 'success'
                          ? <Tag tone="ok" dot>成功</Tag>
                          : r.status === 'rejected'
                            ? <Tag tone="warn" dot>已拒绝</Tag>
                            : <Tag tone="err" dot>{labelStatus(r.status)}</Tag>}
                      </td>
                      <td>{r.lineId || '—'}</td>
                      <td className="v3-small">
                        {r.status === 'rejected'
                          ? `${r.rejectCode ? `${r.rejectCode}：` : ''}${r.rejectReason || '请求被拒绝'}`
                          : r.lineId ? `按已保存策略路由至 ${r.lineId}` : '—'}
                      </td>
                      <td>
                        <button
                          className="v3-link"
                          onClick={() => navigate(`/services/requests?id=${encodeURIComponent(r.requestId)}`)}
                        >
                          查看请求
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="v3-mt-12">
          <AlertBar tone="info">部门负责人只读视图：可查看已授权服务的调度策略与预计流量，但不可修改策略或执行策略演练。</AlertBar>
        </div>
      )}

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>策略版本历史</strong>
          <span className="v3-help">修改策略后版本 +1；历史请求保留原策略版本，不回溯改写。</span>
        </div>
        <div className="svc-table-wrap v3-mt-8">
          <table className="v3-table">
            <thead>
              <tr><th>版本</th><th>策略</th><th>生效时间</th><th>操作人</th><th>说明</th></tr>
            </thead>
            <tbody>
              {history.map((p) => (
                <tr key={p.id}>
                  <td><strong>v{p.version}</strong> {p.version === svc.policy.version && <Tag tone="ok">当前</Tag>}</td>
                  <td>{policyLabel(p.policy)}</td>
                  <td>{fmtDateTime(p.effectiveFrom)}</td>
                  <td>{p.createdBy}</td>
                  <td className="v3-muted">{p.note || '—'}</td>
                </tr>
              ))}
              {history.length === 0 && <tr><td colSpan={5} className="v3-muted">暂无策略版本记录</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ==================== 保障与借用 Tab（部门主体，只读） ==================== */

function GuaranteesTab({
  svc, navigate,
}: {
  svc: ServiceRecord; navigate: (path: string, opts?: { replace?: boolean }) => void;
}) {
  const { state, identity, selectors } = useV3Store();
  const grants = filterGrantsForIdentity(state, identity, state.grants).filter((g) => g.serviceId === svc.id);
  const scopeDepts = deptScopeIds(state, identity);
  const cap = selectors.computeServiceCapacity(state, svc.id);

  const rows = grants.map((g) => {
    const dept = deptOfGrant(g, state.apps);
    const guar = state.guarantees.find((x) => x.serviceId === svc.id && x.status === 'active' && deptOfGuarantee(x, state.apps) === dept);
    const borrow = selectors.computeBorrowCap(state, dept, svc.id);
    return { g, dept, guar, borrow };
  });
  const deptSet = Array.from(new Set(rows.map((r) => r.dept)));
  const borrows = state.borrows.filter((b) => {
    if (b.serviceId !== svc.id) return false;
    if (!scopeDepts) return true;
    return scopeDepts.includes(lenderDeptOf(b, state.apps)) || scopeDepts.includes(borrowerDeptOf(b, state.apps));
  });
  const activeGuarantees = rows.filter((r) => r.guar);
  const totalGuarInput = activeGuarantees.reduce((a, r) => a + (r.guar?.input || 0), 0);
  const totalGuarOutput = activeGuarantees.reduce((a, r) => a + (r.guar?.output || 0), 0);
  const sharedCount = rows.filter((r) => r.g.mode === 'shared').length;
  const guaranteeCount = rows.filter((r) => r.g.mode === 'guarantee').length;
  const activeBorrowCount = borrows.filter((b) => b.status === 'active').length;

  return (
    <div className="svc-tab-body">
      <AlertBar tone="info">
        共享/保障/借用以<strong>部门</strong>为主体，只读汇总当前服务的部门授权、时段保障与借用上限；数据来自模型服务授权、部门保障与借用记录，可在产能台账查看逐窗明细。
      </AlertBar>

      <div className="svc-metric-grid v3-mt-12">
        <div className="svc-metric">
          <div className="svc-metric-label">服务可用产能（输入/输出 Token/s）</div>
          <div className="svc-metric-value v3-num">{cap.status === 'pending_confirm' ? '待确认' : `${fmtInt(cap.availableInput)} / ${fmtInt(cap.availableOutput)}`}</div>
          <div className="svc-metric-sub">标准 {fmtInt(cap.standardInput)} / {fmtInt(cap.standardOutput)}</div>
        </div>
        <div className="svc-metric">
          <div className="svc-metric-label">部门保障合计（输入/输出 Token/s）</div>
          <div className="svc-metric-value v3-num">{fmtInt(totalGuarInput)} / {fmtInt(totalGuarOutput)}</div>
          <div className="svc-metric-sub">{activeGuarantees.length} 条生效保障</div>
        </div>
        <div className="svc-metric">
          <div className="svc-metric-label">部门授权</div>
          <div className="svc-metric-value v3-num">{rows.length}</div>
          <div className="svc-metric-sub">保障授权 {guaranteeCount} · 共享授权 {sharedCount}</div>
        </div>
        <div className="svc-metric">
          <div className="svc-metric-label">借用记录</div>
          <div className="svc-metric-value v3-num">{borrows.length}</div>
          <div className="svc-metric-sub">生效中 {activeBorrowCount}</div>
        </div>
      </div>

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>部门授权、保障与借用上限</strong>
          <button className="v3-btn ghost sm" data-testid="btn-open-ledger" onClick={() => navigate(`/capacity/ledger?service=${encodeURIComponent(svc.id)}`)}>
            查看产能台账 <Icon name="arrow-right" size={13} />
          </button>
        </div>
        <div className="svc-table-wrap v3-mt-8">
          {rows.length === 0 ? (
            <EmptyState icon="shield" title="当前服务尚无可查看的部门授权" desc="部门授权由平台运营在需求/保障流程中维护；当前身份仅可见本部门相关授权。" />
          ) : (
            <table className="v3-table">
              <thead>
                <tr>
                  <th>部门</th>
                  <th>授权模式</th>
                  <th>借用许可</th>
                  <th>时段保障（输入/输出 Token/s）</th>
                  <th>借用上限 / 当前可借（输入/输出）</th>
                  <th>限流（RPM / TPM / 并发）</th>
                  <th>有效期</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ g, dept, guar, borrow }) => (
                  <tr key={g.id} data-testid={`grant-row-${g.id}`}>
                    <td><strong>{dept}</strong></td>
                    <td><Tag tone={g.mode === 'guarantee' ? 'brand' : 'ghost'}>{grantModeLabel(g.mode)}</Tag></td>
                    <td>
                      {g.mode === 'guarantee'
                        ? (g.allowBorrow ? <span className="v3-text-ok">允许借用</span> : <span className="v3-muted">禁止借用</span>)
                        : <span className="v3-muted">共享不涉及</span>}
                    </td>
                    <td>
                      {guar
                        ? (
                          <>
                            {fmtInt(guar.input)} / {fmtInt(guar.output)}
                            <div className="v3-small v3-muted">{guar.allDay ? '全天' : `${guar.dailyStart}–${guar.dailyEnd}`} · 命中率 {fmtPercent(guar.hitRatePct / 100, 0)}</div>
                          </>
                        )
                        : <span className="v3-muted">{g.mode === 'shared' ? '共享余量（不占独立保障）' : '—'}</span>}
                    </td>
                    <td className="v3-num">
                      {g.mode === 'guarantee'
                        ? (
                          <>
                            {fmtInt(borrow.maxBorrowInput)} / {fmtInt(borrow.maxBorrowOutput)}
                            <div className="v3-small v3-muted">当前可借 {fmtInt(borrow.availableNowInput)} / {fmtInt(borrow.availableNowOutput)}</div>
                            <div className="v3-small v3-text-2">{borrow.reason}</div>
                          </>
                        )
                        : <span className="v3-muted">不涉及借用</span>}
                    </td>
                    <td className="v3-num">{fmtInt(g.limits.rpm)} / {fmtInt(g.limits.tpm)} / {fmtInt(g.limits.maxConcurrency)}</td>
                    <td>{fmtDateRange(g.validFrom, g.validTo)}</td>
                    <td><Tag tone={statusTone(g.status)} dot>{labelStatus(g.status)}</Tag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="v3-help v3-mt-8">
          部门集合：{deptSet.length ? deptSet.join('、') : '—'}。保障与共享可同时使用；借用上限受未使用保障余量、服务余量与保障回升/回收状态约束（只读说明，调整请前往产能台账）。
        </div>
      </div>

      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row">
          <strong>借用记录</strong>
          <span className="v3-help">主体为部门；生效借用计入借出部门可借上限占用。</span>
        </div>
        <div className="svc-table-wrap v3-mt-8">
          {borrows.length === 0 ? (
            <div className="svc-note">当前服务暂无借用记录。</div>
          ) : (
            <table className="v3-table">
              <thead>
                <tr>
                  <th>借出部门</th>
                  <th>借入部门</th>
                  <th className="num">借用输入 / 输出（Token/s）</th>
                  <th>开始时间</th>
                  <th>状态</th>
                  <th className="num">已归还（输入 / 输出）</th>
                </tr>
              </thead>
              <tbody>
                {borrows.map((b) => (
                  <tr key={b.id} data-testid={`borrow-row-${b.id}`}>
                    <td><strong>{lenderDeptOf(b, state.apps)}</strong></td>
                    <td>{borrowerDeptOf(b, state.apps)}</td>
                    <td className="num v3-num">{fmtInt(b.input)} / {fmtInt(b.output)}</td>
                    <td>{fmtDateTime(b.startedAt)}</td>
                    <td><Tag tone={b.status === 'active' ? 'ok' : b.status === 'reclaiming' ? 'warn' : 'ghost'} dot>{b.status === 'active' ? '借用中' : b.status === 'reclaiming' ? '回收中' : '已归还'}</Tag></td>
                    <td className="num v3-num">{fmtInt(b.returnedInput)} / {fmtInt(b.returnedOutput)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

/* ==================== 调用说明 Tab ==================== */

function CallDocsTab({ svc }: { svc: ServiceRecord }) {
  const { state } = useV3Store();
  const imgInfo = serviceImageInfo(state, svc);
  const model = state.models.find((m) => m.id === svc.modelId);
  const ver = model?.versions.find((v) => v.id === svc.versionId);
  const sample = state.config.sampleRequest;
  const route = svc.policy.type === 'pinned'
    ? `指定产线 ${svc.policy.pinnedLineId || '（未选择）'}`
    : policyLabel(svc.policy);
  return (
    <div className="svc-tab-body">
      <div className="svc-card">
        <div className="svc-section-title">直连调用说明</div>
        <div className="v3-help v3-mt-4">
          在线体验与网关模拟均按<strong>模型服务</strong>直连调用，无需选择接入主体或配置凭据；服务需为已启用状态且存在健康端点，否则返回可读的拒绝原因。
        </div>
        <KeyValue
          cols={2}
          items={[
            { label: '接入地址', value: <code className="v3-code">{svc.gatewayUrl}</code> },
            { label: '调用标识', value: <span className="v3-mono">{svc.callId}</span> },
            { label: '模型版本', value: `${model?.name || svc.modelId} ${ver?.version || svc.versionId}` },
            {
              label: '推理镜像 / 推理框架 / 运行环境',
              value: imgInfo
                ? `${imgInfo.imageId}${imgInfo.imageName ? ` ${imgInfo.imageName}` : ''} · ${imgInfo.engine} ${imgInfo.engineVersion} · ${imgInfo.runtime} ${imgInfo.runtimeVersion}`
                : '—（未关联推理镜像）',
            },
            { label: '调度策略', value: `${policyLabel(svc.policy)} · v${svc.policy.version}（${route}）` },
            { label: '状态', value: <Tag tone={statusTone(svc.status)} dot>{serviceStatusLabel(svc.status)}</Tag> },
          ]}
        />
      </div>
      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row"><strong>样例请求</strong><Tag tone="ghost">模拟</Tag></div>
        <pre className="svc-note" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{`POST ${svc.gatewayUrl}
Content-Type: application/json

{
  "serviceId": "${svc.id}",
  "prompt": "${state.formExamples.prompt || '你好，请介绍一下 Token 工厂 V3 演示。'}",
  "dept": "${'平台演示'}",   // 可选：部门统计维度，缺省为平台演示
  "requestNo": "REQ-20270102-0001",   // 可选：同服务 + 同请求号去重，不重复计量
  "inputTokens": ${sample.inputTokens},
  "hitTokens": ${sample.hitTokens},
  "outputTokens": ${sample.outputTokens}
}`}</pre>
        <div className="v3-help v3-mt-8">
          新增直连请求默认示例：输入 {fmtInt(sample.inputTokens)} / 命中 {fmtInt(sample.hitTokens)} / 输出 {fmtInt(sample.outputTokens)} Token，计费总 Token 为 {fmtInt(sample.inputTokens + sample.outputTokens)}（输入 + 输出），命中率 {fmtPercent(sample.inputTokens > 0 ? sample.hitTokens / sample.inputTokens : null, 1)}。
        </div>
      </div>
      <div className="svc-card v3-mt-12">
        <div className="svc-card-title-row"><strong>常见失败原因</strong></div>
        <div className="svc-two-col v3-help">
          <div><Tag tone="warn">SERVICE_DISABLED</Tag> 模型服务当前未启用（草稿/已停用）。</div>
          <div><Tag tone="warn">NO_HEALTHY_ENDPOINT</Tag> 同版本产线均不可用（停机/故障/端点异常）。</div>
          <div><Tag tone="warn">PINNED_LINE_UNAVAILABLE</Tag> 指定产线当前不可用，请恢复产线或修改策略。</div>
          <div><Tag tone="warn">校验失败</Tag> 请求号非法、Token 参数越界等输入校验错误。</div>
        </div>
        <div className="v3-help v3-mt-8">失败请求记录为拒绝事件（无用量、不计入成功率分母），原因可在请求记录中查看。</div>
      </div>
    </div>
  );
}

/* ==================== 服务详情抽屉 ==================== */

function ServiceDetailDrawer({
  serviceId, initialTab, onClose, navigate, notify,
}: {
  serviceId: string; initialTab?: string; onClose: () => void;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, identity, actions, selectors } = useV3Store();
  const svc = state.services.find((s) => s.id === serviceId) || null;
  const canConfigure = canConfigureService(identity);
  const [tab, setTab] = useState(initialTab || 'lines');
  const [actionErr, setActionErr] = useState('');
  const [actionOk, setActionOk] = useState('');
  const [busyPublish, setBusyPublish] = useState(false);
  const [confirmToggle, setConfirmToggle] = useState(false);

  useEffect(() => {
    setTab(initialTab || 'lines');
    setActionErr('');
    setActionOk('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId]);

  if (!svc) return null;

  const cap = selectors.computeServiceCapacity(state, svc.id);
  const healthyCount = cap.lines.filter((l) => l.schedulable && l.endpointHealthy).length;
  const model = state.models.find((m) => m.id === svc.modelId);
  const ver = model?.versions.find((v) => v.id === svc.versionId);
  const svcGrants = filterGrantsForIdentity(state, identity, state.grants).filter((g) => g.serviceId === svc.id);

  const doPublish = () => {
    if (busyPublish || !canConfigure) return;
    setBusyPublish(true);
    setActionErr('');
    setActionOk('');
    try {
      const res = actions.publishService({ serviceId: svc.id });
      if (!res.ok) {
        setActionErr(res.error || '发布失败');
        return;
      }
      const msg = `模型服务 ${svc.callId} 已启用，网关入口 ${svc.gatewayUrl} 已开放`;
      setActionOk(msg);
      notify(msg, 'ok');
    } finally {
      setBusyPublish(false);
    }
  };

  const doToggle = () => {
    if (!canConfigure || busyPublish) return;
    setBusyPublish(true);
    setActionErr('');
    setActionOk('');
    try {
      const res = actions.toggleServiceStatus({ serviceId: svc.id, enabled: svc.status !== 'enabled' });
      if (!res.ok) {
        setActionErr(res.error || (svc.status === 'enabled' ? '停用失败' : '启用失败'));
        setConfirmToggle(false);
        return;
      }
      const msg = svc.status === 'enabled' ? `模型服务 ${svc.callId} 已停用，新请求将被拒绝` : `模型服务 ${svc.callId} 已启用`;
      setActionOk(msg);
      notify(msg, 'ok');
      setConfirmToggle(false);
    } finally {
      setBusyPublish(false);
    }
  };

  const tabs = [
    { key: 'lines', label: '产线', count: svc.lineIds.length },
    { key: 'policy', label: '调度策略' },
    { key: 'guarantees', label: '保障与借用', count: svcGrants.length },
    { key: 'trial', label: '在线体验' },
    { key: 'docs', label: '调用说明' },
  ];
  const imgInfo = serviceImageInfo(state, svc);
  const modelVer = `${model?.name || svc.modelId} ${ver?.version || svc.versionId}`;

  return (
    <Drawer
      open
      title={<span>模型服务详情 <Tag tone="ghost">{svc.id}</Tag></span>}
      subtitle={<span>接入地址 <code className="v3-code">{svc.gatewayUrl}</code> · 模拟网关（不调用真实后端）</span>}
      onClose={onClose}
      width={1040}
      testId="service-detail-drawer"
      className="svc-detail-drawer"
    >
      <div className="svc-hero">
        <div className="svc-hero-top">
          <div className="svc-hero-name">
            <span>{svc.displayName || svc.callId}</span>
            <Tag tone={statusTone(svc.status)} dot>{serviceStatusLabel(svc.status)}</Tag>
            <Tag tone="ghost">策略 {policyLabel(svc.policy)} · v{svc.policy.version}</Tag>
          </div>
          <div className="svc-hero-actions">
            {canConfigure && svc.status !== 'enabled' && (
              <LoadingButton
                className="v3-btn primary"
                busy={busyPublish}
                onClick={doPublish}
                data-testid="btn-publish-service"
              >
                {svc.status === 'draft' ? '发布服务' : '启用服务'}
              </LoadingButton>
            )}
            {canConfigure && svc.status === 'enabled' && (
              <button
                className="v3-btn ghost"
                data-testid="btn-toggle-service"
                disabled={busyPublish}
                onClick={() => setConfirmToggle(true)}
              >
                停用服务
              </button>
            )}
            <button
              className="v3-btn primary"
              data-testid="btn-online-trial"
              onClick={() => setTab('trial')}
            >
              <Icon name="play" size={15} /> 在线体验
            </button>
          </div>
        </div>
        <div className="svc-hero-meta">
          <div className="svc-hero-meta-item"><span>调用标识</span><strong className="v3-mono">{svc.callId}</strong></div>
          <div className="svc-hero-meta-item"><span>模型版本</span><strong>{modelVer}</strong></div>
          <div className="svc-hero-meta-item">
            <span>推理镜像 / 推理框架</span>
            <strong>
              {imgInfo
                ? `${imgInfo.imageId}${imgInfo.imageName ? ` ${imgInfo.imageName}` : ''} · ${imgInfo.engine} ${imgInfo.engineVersion} · ${imgInfo.runtime} ${imgInfo.runtimeVersion}`
                : '—'}
            </strong>
          </div>
          <div className="svc-hero-meta-item"><span>健康产线</span><strong>{healthyCount} / {svc.lineIds.length}</strong></div>
          <div className="svc-hero-meta-item"><span>可用吞吐（输入 / 输出）</span><strong className="v3-num">{cap.status === 'pending_confirm' ? '待确认' : `${fmtInt(cap.availableInput)} / ${fmtInt(cap.availableOutput)} Token/s`}</strong></div>
          <div className="svc-hero-meta-item"><span>绑定产线</span><strong>{svc.lineIds.length ? svc.lineIds.join('、') : '—'}</strong></div>
        </div>
        {!canConfigure && (
          <div className="svc-scope-inline">
            部门负责人只读视图：仅可查看本部门已获授权的服务，不可新建/绑定/发布/停用服务或修改策略；可在“在线体验”中直连调用已授权服务。
          </div>
        )}
      </div>

      {actionErr && <div className="v3-mt-12" data-testid="service-action-error"><AlertBar tone="err">{actionErr}</AlertBar></div>}
      {actionOk && <div className="v3-mt-12" data-testid="service-action-ok"><AlertBar tone="ok">{actionOk}</AlertBar></div>}

      <div className="svc-detail-tabs">
        <Tabs tabs={tabs} value={tab} onChange={setTab} testIdPrefix="tab" />
      </div>

      {tab === 'lines' && <LinesTab svc={svc} canConfigure={canConfigure} notify={notify} />}
      {tab === 'docs' && <CallDocsTab svc={svc} />}
      {tab === 'policy' && (
        <PolicyTab svc={svc} canConfigure={canConfigure} navigate={navigate} notify={notify} />
      )}
      {tab === 'guarantees' && <GuaranteesTab svc={svc} navigate={navigate} />}
      {tab === 'trial' && (
        <div className="svc-tab-body">
          {!canTrialService(state, identity, svc.id) ? (
            <AlertBar tone="warn">当前身份未获授权调用该服务，不能在线体验。</AlertBar>
          ) : (
            <TrialPanel key={svc.id} defaultServiceId={svc.id} navigate={navigate} notify={notify} />
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmToggle}
        title={`停用模型服务 ${svc.callId}`}
        confirmLabel="确认停用"
        tone="danger"
        busy={busyPublish}
        onCancel={() => setConfirmToggle(false)}
        onConfirm={doToggle}
        testId="toggle-service-confirm"
        confirmTestId="btn-toggle-service-confirm"
      >
        <div>确认停用模型服务 <strong>{svc.displayName}</strong>？</div>
        <div className="v3-mt-8 v3-text-2">
          停用后网关将拒绝新请求（SERVICE_DISABLED）；已有授权与历史请求记录保留，可随时重新启用。绑定产线与保障记录不变。
        </div>
      </ConfirmDialog>
    </Drawer>
  );
}

/* ==================== P12 列表页 ==================== */

export function ServicesPage({ navigate, notify, query }: PageProps) {
  const { state, identity, actions, selectors } = useV3Store();
  const canConfigure = canConfigureService(identity);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [newOpen, setNewOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState('lines');
  const queryHandledRef = useRef(false);
  const notifiedRef = useRef('');

  const allVisible = useMemo(() => filterServicesForIdentity(state, identity, state.services), [state, identity]);

  // 深链 ?id= / ?service=（旧链接安全跳转可能带 service）
  useEffect(() => {
    if (queryHandledRef.current) return;
    const qid = query.get('id') || query.get('service');
    if (!qid) return;
    queryHandledRef.current = true;
    if (allVisible.some((s) => s.id === qid)) {
      setDetailId(qid);
    } else if (state.services.some((s) => s.id === qid) && identity === 'appowner') {
      const key = `svc-${qid}`;
      if (notifiedRef.current !== key) {
        notifiedRef.current = key;
        notify(`无权查看模型服务 ${qid}（未获授权或已撤销），已返回可访问列表。`, 'warn');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // 权限动态变化：当前打开的服务不再可见时关闭并提示
  useEffect(() => {
    if (!detailId) return;
    if (allVisible.some((s) => s.id === detailId)) return;
    const key = `close-${detailId}`;
    if (notifiedRef.current !== key) {
      notifiedRef.current = key;
      notify(`模型服务 ${detailId} 当前不可访问（可能已撤权或重置），已关闭详情。`, 'warn');
    }
    setDetailId(null);
  }, [detailId, allVisible, notify]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allVisible.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (!q) return true;
      const model = state.models.find((m) => m.id === s.modelId);
      return [s.id, s.displayName, s.name, s.callId, model?.name || '', s.modelId].some((t) => t.toLowerCase().includes(q));
    });
  }, [allVisible, search, statusFilter, state.models]);

  useEffect(() => { setPage(1); }, [search, statusFilter]);

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const curPage = Math.min(page, totalPages);
  const rows = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);
  const hasFilter = !!search.trim() || statusFilter !== 'all';

  const openDetail = (id: string, tab?: string) => {
    setDetailTab(tab || 'lines');
    setDetailId(id);
  };

  return (
    <div className="v3-page svc-page" data-testid="page-P12">
      <PageHeader
        title="模型服务"
        subtitle={<span>一个模型服务固定一个模型版本，可绑多条产线；统一网关按策略调度、限流并记录请求。模拟数据。</span>}
        actions={(
          <>
            {identity === 'appowner' && <Tag tone="info">部门负责人只读视图</Tag>}
            {canConfigure && (
              <button className="v3-btn primary" data-testid="btn-new-service" onClick={() => setNewOpen(true)}>
                <Icon name="plus" size={16} /> 新建服务
              </button>
            )}
          </>
        )}
      />

      {identity === 'appowner' && (
        <div className="v3-mb-12">
          <AlertBar tone="info">
            当前身份：部门负责人（客服部 · 林晓）。仅可查看本部门已获授权的服务与该范围内配置，不可新建、绑定/摘除产线、发布/停用或修改策略；可在已授权服务的“在线体验”中按服务直接调用。{scopeHint(identity, state)}
          </AlertBar>
        </div>
      )}

      <FilterBar
        actions={(
          <>
            {hasFilter && (
              <button className="v3-btn ghost sm" onClick={() => { setSearch(''); setStatusFilter('all'); }}>清除筛选</button>
            )}
            <span className="v3-muted v3-small">共 {filtered.length} 个服务</span>
          </>
        )}
      >
        <input
          className="v3-input"
          data-testid="service-search"
          placeholder="搜索服务名称、调用标识或模型"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="v3-select"
          data-testid="service-status-filter"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">全部状态</option>
          <option value="enabled">已启用</option>
          <option value="draft">草稿</option>
          <option value="disabled">已停用</option>
        </select>
      </FilterBar>

      <div className="v3-card">
        <div className="v3-card-b np">
          {allVisible.length === 0 ? (
            <EmptyState
              icon="layers"
              title={identity === 'appowner' ? '暂无可访问的模型服务' : '还没有模型服务'}
              desc={identity === 'appowner'
                ? '当前没有已授权的模型服务（可能尚未授权、授权已撤销或已过期）。可联系平台运营确认部门授权；请求记录与用量仅含本部门数据。'
                : '创建模型服务并绑定同模型版本的运行中产线，发布后即可在统一网关调用。'}
              action={identity === 'appowner'
                ? <button className="v3-btn primary" onClick={() => navigate('/services/requests')}>查看请求记录</button>
                : <button className="v3-btn primary" data-testid="btn-empty-new-service" onClick={() => setNewOpen(true)}>新建服务</button>}
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合条件的模型服务"
              desc="当前筛选或搜索条件未匹配到服务，可清除条件查看全部。"
              action={<button className="v3-btn" onClick={() => { setSearch(''); setStatusFilter('all'); }}>清除筛选</button>}
            />
          ) : (
            <>
              <div className="v3-table-wrap">
              <table className="v3-table svc-list-table">
                <thead>
                  <tr>
                    <th>服务名称</th>
                    <th>调用标识</th>
                    <th>模型版本</th>
                    <th className="num">健康产线数</th>
                    <th className="num">可用吞吐（输入 / 输出 Token/s）</th>
                    <th>调度策略</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => {
                    const cap = selectors.computeServiceCapacity(state, s.id);
                    const healthy = cap.lines.filter((l) => l.schedulable && l.endpointHealthy).length;
                    const unhealthyReasons = cap.lines
                      .filter((l) => !l.schedulable || !l.endpointHealthy)
                      .map((l) => `${l.lineId}:${!l.endpointHealthy ? '端点异常' : (l.reason || '不可调度')}`);
                    const canTrial = canTrialService(state, identity, s.id);
                    return (
                      <tr
                        key={s.id}
                        data-testid={`service-row-${s.id}`}
                        className="svc-click-row"
                        onClick={() => openDetail(s.id)}
                      >
                        <td>
                          <button className="v3-link svc-name-link" onClick={(e) => { e.stopPropagation(); openDetail(s.id); }}>
                            {s.displayName || s.name}
                          </button>
                          <div className="v3-small v3-muted">{s.id} · {s.description || '—'}</div>
                        </td>
                        <td className="v3-mono">{s.callId}</td>
                        <td>{serviceModelText(state, s)}</td>
                        <td className="num v3-num">
                          <strong>{healthy} / {s.lineIds.length}</strong>
                          {unhealthyReasons.length > 0 && (
                            <div className="v3-small v3-text-warn" title={unhealthyReasons.join('；')}>部分产线不可用</div>
                          )}
                        </td>
                        <td className="num v3-num">
                          {cap.status === 'pending_confirm'
                            ? <span className="v3-text-warn">待确认</span>
                            : <>{fmtInt(cap.availableInput)} / {fmtInt(cap.availableOutput)}</>}
                        </td>
                        <td>{policyLabel(s.policy)} <span className="v3-muted v3-small">v{s.policy.version}</span></td>
                        <td><Tag tone={statusTone(s.status)} dot>{serviceStatusLabel(s.status)}</Tag></td>
                        <td>
                          <div className="v3-row-actions">
                            <button className="v3-btn ghost sm" onClick={(e) => { e.stopPropagation(); openDetail(s.id); }}>详情</button>
                            {canTrial && (
                              <button className="v3-btn ghost sm" data-testid="btn-row-trial" onClick={(e) => { e.stopPropagation(); openDetail(s.id, 'trial'); }}>在线体验</button>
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

      {detailId && allVisible.some((s) => s.id === detailId) && (
        <ServiceDetailDrawer
          serviceId={detailId}
          initialTab={detailTab}
          onClose={() => setDetailId(null)}
          navigate={navigate}
          notify={notify}
        />
      )}

      <NewServiceModal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(svc) => {
          setNewOpen(false);
          setDetailTab('lines');
          setDetailId(svc.id);
        }}
        notify={notify}
      />
    </div>
  );
}