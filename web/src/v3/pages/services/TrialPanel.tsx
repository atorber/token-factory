import React, { useEffect, useRef, useState } from 'react';
import { useV3Store, deptOfGrant } from '../../mock';
import type { RequestRecord } from '../../mock';
import { filterServicesForIdentity } from '../../permissions';
import { AlertBar, EmptyState, LoadingButton, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtMs, fmtPercent } from '../../format';
import {
  POLICY_LABELS, copyText, fmtDateTime, lineChipLabel,
  Field, requestStatusMeta, serviceModelShort,
} from './shared';

interface TrialSubmission {
  serviceId: string;
  requestNo: string;
  prompt: string;
  dept: string;
  inputTokens: number;
  hitTokens: number;
  outputTokens: number;
}

interface TrialOutcome {
  request: RequestRecord;
  deduplicated?: boolean;
  reason?: string;
}

function makeRequestNo(): string {
  const ts = Date.now().toString(36).toUpperCase().slice(-6);
  const rand = Math.random().toString(36).slice(2, 5).toUpperCase();
  return `REQ-UI-${ts}-${rand}`;
}

function buildChunks(req: RequestRecord): string[] {
  return [
    '【模拟流式响应】正在生成回答…\n',
    `已路由至产线 ${req.lineId || '—'}，首 Token ${req.firstTokenLatencyMs ?? '—'} ms。\n`,
    '检索命中上下文，组织答复要点；',
    '逐段返回输出内容（模拟 SSE chunk）；\n',
    '生成完成，已记录用量与追踪号。',
  ];
}

export interface TrialPanelProps {
  /** 默认选中的服务（P12 当前服务）。 */
  defaultServiceId?: string;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}

export function TrialPanel({ defaultServiceId, navigate, notify }: TrialPanelProps) {
  const { state, identity, identityInfo, actions } = useV3Store();

  const svcOptions = filterServicesForIdentity(state, identity, state.services);
  const svcKey = svcOptions.map((s) => s.id).join(',');
  const pickInitialService = () => {
    if (defaultServiceId && svcOptions.some((s) => s.id === defaultServiceId)) return defaultServiceId;
    return svcOptions[0]?.id || '';
  };
  const pickInitialDept = () => (identity === 'appowner' ? (identityInfo.dept || '客服部') : '');

  const [serviceId, setServiceId] = useState<string>(pickInitialService);
  const [dept, setDept] = useState<string>(pickInitialDept);
  const [prompt, setPrompt] = useState<string>(state.formExamples.prompt || '');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [outcome, setOutcome] = useState<TrialOutcome | null>(null);
  const [error, setError] = useState('');
  const [lastSubmit, setLastSubmit] = useState<TrialSubmission | null>(null);
  const [replayNote, setReplayNote] = useState('');
  const [copiedTrace, setCopiedTrace] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (defaultServiceId && svcOptions.some((s) => s.id === defaultServiceId) && serviceId !== defaultServiceId) {
      setServiceId(defaultServiceId);
    } else if (svcOptions.length && !svcOptions.some((s) => s.id === serviceId)) {
      setServiceId(defaultServiceId && svcOptions.some((s) => s.id === defaultServiceId) ? defaultServiceId : svcOptions[0].id);
    }
    if (!svcOptions.length && serviceId) setServiceId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svcKey, defaultServiceId]);

  const selectedService = state.services.find((s) => s.id === serviceId);

  const deptOptions = (() => {
    const set = new Set<string>(['平台演示']);
    for (const g of state.grants) set.add(deptOfGrant(g, state.apps));
    for (const d of [identityInfo.dept, '客服部', '产品部', '办公室']) if (d) set.add(d);
    return Array.from(set).filter(Boolean);
  })();

  const resetOutcome = () => {
    clearTimer();
    setOutcome(null);
    setError('');
    setStreamText('');
    setReplayNote('');
    setBusy(false);
    setSending(false);
    setLastSubmit(null);
  };

  const handleSend = async () => {
    if (busy || sending) return;
    setError('');
    setReplayNote('');
    if (!serviceId) {
      setError('请选择模型服务');
      return;
    }
    if (!prompt.trim()) {
      setError('请输入提示词后再发送');
      return;
    }
    const sample = state.config.sampleRequest;
    const submission: TrialSubmission = {
      serviceId,
      dept: dept.trim(),
      requestNo: makeRequestNo(),
      prompt: prompt.trim(),
      inputTokens: sample.inputTokens,
      hitTokens: sample.hitTokens,
      outputTokens: sample.outputTokens,
    };
    setBusy(true);
    setOutcome(null);
    setStreamText('');
    try {
      const res = actions.onlineTrial({
        serviceId: submission.serviceId,
        dept: submission.dept || undefined,
        requestNo: submission.requestNo,
        prompt: submission.prompt,
        inputTokens: submission.inputTokens,
        hitTokens: submission.hitTokens,
        outputTokens: submission.outputTokens,
      });
      if (!res.ok) {
        setError(res.error || '模拟调用失败');
        setLastSubmit(submission);
        return;
      }
      const data = res.data as { request: RequestRecord; accepted: boolean; deduplicated?: boolean; reason?: string };
      const req = data.request;
      setLastSubmit(submission);
      if (!data.accepted || req.status === 'rejected' || req.status === 'failed') {
        setOutcome({ request: req, reason: data.reason });
        return;
      }
      // 成功：逐段模拟流式输出
      setSending(true);
      const chunks = buildChunks(req);
      let idx = 0;
      await new Promise<void>((resolve) => {
        timerRef.current = window.setInterval(() => {
          idx += 1;
          setStreamText(chunks.slice(0, idx).join(''));
          if (idx >= chunks.length) {
            clearTimer();
            resolve();
          }
        }, 140);
      });
      setSending(false);
      setOutcome({ request: req, reason: data.reason });
    } catch (e) {
      setError(`模拟调用异常：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
      setSending(false);
    }
  };

  const handleReplay = () => {
    if (busy || sending || !lastSubmit) return;
    setBusy(true);
    setError('');
    setReplayNote('');
    try {
      const sub = lastSubmit;
      const res = actions.onlineTrial({
        serviceId: sub.serviceId,
        dept: sub.dept || undefined,
        requestNo: sub.requestNo,
        prompt: sub.prompt,
        inputTokens: sub.inputTokens,
        hitTokens: sub.hitTokens,
        outputTokens: sub.outputTokens,
      });
      if (!res.ok) {
        setError(res.error || '重放失败');
        return;
      }
      const data = res.data as { request: RequestRecord; accepted: boolean; deduplicated?: boolean; reason?: string };
      if (data.deduplicated) {
        setReplayNote(`同请求号 ${sub.requestNo} 已去重：返回原请求 ${data.request.id}（追踪号 ${data.request.traceId}），不重复计量。`);
      } else {
        setOutcome({ request: data.request, deduplicated: data.deduplicated, reason: data.reason });
        setReplayNote('');
      }
    } catch (e) {
      setError(`重放异常：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyTrace = async () => {
    if (!outcome) return;
    const ok = await copyText(outcome.request.traceId);
    if (ok) {
      setCopiedTrace(true);
      notify(`追踪号 ${outcome.request.traceId} 已复制`, 'ok');
      window.setTimeout(() => setCopiedTrace(false), 1800);
    } else {
      notify('复制失败，请手动选择追踪号复制', 'warn');
    }
  };

  if (!svcOptions.length) {
    return (
      <AlertBar tone="warn">
        {identity === 'appowner'
          ? '当前没有有效的服务授权（可能已被撤销或过期），不能在线体验；仅可查看本部门请求与用量记录。'
          : '当前没有可体验的模型服务，请先创建模型服务、绑定产线并启用。'}
      </AlertBar>
    );
  }

  const sample = state.config.sampleRequest;
  const isRunning = busy || sending;
  const reqStatus = outcome ? requestStatusMeta(outcome.request) : null;
  const model = selectedService ? state.models.find((m) => m.id === selectedService.modelId) : null;
  const ver = model?.versions.find((v) => v.id === selectedService?.versionId);
  const line = outcome?.request.lineId ? state.lines.find((l) => l.id === outcome.request.lineId) : null;
  const hitRate = outcome && outcome.request.inputTokens > 0 ? outcome.request.hitTokens / outcome.request.inputTokens : null;
  const displayDept = outcome ? (outcome.request.dept || '平台演示') : (dept || '平台演示');

  return (
    <div className="svc-trial">
      <div className="svc-card svc-trial-form">
        <AlertBar tone="info">
          在线体验直接按模型服务调用：无需选择接入主体或填写凭据；底座按服务状态与调度策略路由，并记录请求、用量与追踪号。
        </AlertBar>
        <div className="v3-form-grid v3-mt-12">
          <Field
            label="选择模型服务"
            help={selectedService ? (
              <span>
                调用标识 <code className="v3-code">{selectedService.callId}</code> · {selectedService.status === 'enabled' ? '已启用' : '未启用（调用将被拒绝）'}
              </span>
            ) : '无可用服务'}
          >
            <select
              className="v3-select"
              data-testid="trial-service-select"
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                resetOutcome();
              }}
            >
              {svcOptions.map((s) => (
                <option key={s.id} value={s.id}>{s.id} · {s.callId} · {serviceModelShort(state, s)}</option>
              ))}
            </select>
          </Field>
          <Field label="部门（可选）" help="不选时按“平台演示”记录；部门用于请求记录与用量统计维度。">
            <select
              className="v3-select"
              data-testid="trial-dept-select"
              value={dept}
              disabled={identity === 'appowner'}
              onChange={(e) => setDept(e.target.value)}
            >
              <option value="">平台演示（默认）</option>
              {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </Field>
          <Field
            label="提示词"
            required
            full
            help={`样例请求用量：输入 ${fmtInt(sample.inputTokens)} / 命中 ${fmtInt(sample.hitTokens)} / 输出 ${fmtInt(sample.outputTokens)} Token（命中已含在输入内；计费总 Token = 输入 + 输出 = ${fmtInt(sample.inputTokens + sample.outputTokens)}）。模拟响应逐段出现，发送期间按钮锁定。`}
          >
            <textarea
              className="v3-textarea"
              data-testid="trial-prompt"
              rows={3}
              placeholder="输入提示词，例如：你好，请介绍一下 Token 工厂 V3 演示。"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </Field>
        </div>
        <div className="svc-trial-actions">
          <LoadingButton
            className="v3-btn primary"
            data-testid="btn-send-trial"
            busy={isRunning}
            disabled={!serviceId}
            onClick={handleSend}
          >
            <Icon name="send" size={15} /> 发送（流式模拟）
          </LoadingButton>
          <span className="v3-help">
            当前服务：{selectedService ? `${selectedService.id} ${selectedService.displayName}` : '—'}
            {model ? ` · ${model.name} ${ver?.version || selectedService?.versionId || ''}` : ''}
            {' '}· 部门：{displayDept}
          </span>
        </div>
        {error && <div className="v3-mt-12" data-testid="trial-error"><AlertBar tone="err">{error}</AlertBar></div>}
      </div>

      {!lastSubmit && !outcome && (
        <div className="svc-card v3-mt-12">
          <EmptyState
            icon="send"
            title="在线体验（模拟直连）"
            desc={<span>选择服务、输入提示词并发送。响应将逐段模拟流式出现，结束后展示实际产线、输入/命中/输出用量（默认 1,000 / 700 / 200 → 1,200 Token）与追踪号，并写入请求记录。发送中锁定按钮，可“重放同请求号”验证去重不重复计量。</span>}
          />
        </div>
      )}

      {(lastSubmit || outcome) && (
        <div className="svc-chat v3-mt-12">
          {lastSubmit && (
            <div className="svc-chat-row user">
              <div className="svc-chat-avatar">输入</div>
              <div className="svc-bubble-user">
                <div className="svc-bubble-meta">{lastSubmit.serviceId} · 部门 {lastSubmit.dept || '平台演示'} · 请求号 {lastSubmit.requestNo}</div>
                <div>{lastSubmit.prompt}</div>
              </div>
            </div>
          )}
          {(sending || (outcome && outcome.request.status !== 'rejected')) && (
            <div className="svc-chat-row">
              <div className="svc-chat-avatar model">模型</div>
              <div className="svc-bubble-assistant">
                <div className="svc-bubble-meta">
                  模型服务（模拟流式）{sending && <span className="svc-typing">生成中…</span>}
                </div>
                <div className="svc-stream-text">{sending ? streamText : (outcome ? buildChunks(outcome.request).join('') : '')}<span className={sending ? 'svc-cursor' : ''} /></div>
              </div>
            </div>
          )}

          {outcome && (
            <div className="svc-result-card" data-testid="trial-result">
              <div className="svc-result-head">
                <div className="v3-flex v3-wrap">
                  <strong>模拟调用结果</strong>
                  <Tag tone={reqStatus?.tone || 'ghost'} dot>{reqStatus?.label}</Tag>
                  {outcome.request.deduplicated && <Tag tone="info">重复请求已去重</Tag>}
                  <Tag tone="ghost">模拟数据</Tag>
                </div>
                <div className="v3-btn-row">
                  <button className="v3-btn ghost sm" data-testid="btn-copy-trace" onClick={handleCopyTrace}>
                    <Icon name="copy" size={14} /> {copiedTrace ? '已复制' : '复制追踪号'}
                  </button>
                  <button
                    className="v3-btn ghost sm"
                    data-testid="btn-replay-request"
                    disabled={isRunning}
                    onClick={handleReplay}
                  >
                    <Icon name="refresh" size={14} /> 重放同请求号
                  </button>
                </div>
              </div>

              {replayNote && (
                <div className="v3-mt-8" data-testid="trial-replay-note">
                  <AlertBar tone="ok">{replayNote}</AlertBar>
                </div>
              )}

              {outcome.request.status === 'rejected' ? (
                <div className="svc-result-fail">
                  <AlertBar tone="err">
                    <div><strong>请求被拒绝：{outcome.request.rejectCode || 'REJECTED'}</strong></div>
                    <div>{outcome.request.rejectReason || outcome.reason || '网关拒绝该请求'}</div>
                  </AlertBar>
                  <div className="svc-kv-mini">
                    <span>服务</span><span>{outcome.request.serviceId} · {displayDept}</span>
                    <span>路由依据</span><span>{outcome.request.routeBasis || '—'}</span>
                    <span>请求号</span><span className="v3-mono">{outcome.request.requestNo}</span>
                    <span>追踪号</span><span className="v3-mono">{outcome.request.traceId}</span>
                    <span>用量</span><span>无用量（拒绝事件不计入成功率分母）</span>
                  </div>
                </div>
              ) : (
                <div className="svc-result-grid">
                  <div className="svc-result-item">
                    <div className="svc-result-label">实际产线</div>
                    <div className="svc-result-value">
                      {outcome.request.lineId || '—'}
                      {line && <span className="v3-muted"> · {line.name} · {lineChipLabel(state, line)}</span>}
                    </div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">端点</div>
                    <div className="svc-result-value v3-mono">{outcome.request.endpointUrl || outcome.request.endpointId || '—'}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">部门</div>
                    <div className="svc-result-value">{displayDept}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">输入 Token</div>
                    <div className="svc-result-value v3-num">{fmtInt(outcome.request.inputTokens)}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">命中 Token（含在输入内）</div>
                    <div className="svc-result-value v3-num">{fmtInt(outcome.request.hitTokens)} <span className="v3-muted">· 命中率 {fmtPercent(hitRate, 1)}</span></div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">输出 Token</div>
                    <div className="svc-result-value v3-num">{fmtInt(outcome.request.outputTokens)}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">计费总 Token（输入 + 输出）</div>
                    <div className="svc-result-value v3-num">{fmtInt(outcome.request.inputTokens + outcome.request.outputTokens)} Token</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">追踪号</div>
                    <div className="svc-result-value v3-mono">{outcome.request.traceId}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">请求号</div>
                    <div className="svc-result-value v3-mono">{outcome.request.requestNo}</div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">策略版本</div>
                    <div className="svc-result-value">
                      {outcome.request.policyVersion ? `v${outcome.request.policyVersion}` : '—'}
                      {outcome.request.policyType ? ` · ${POLICY_LABELS[outcome.request.policyType] || outcome.request.policyType}` : ''}
                    </div>
                  </div>
                  <div className="svc-result-item">
                    <div className="svc-result-label">耗时 / 首 Token</div>
                    <div className="svc-result-value v3-num">{fmtMs(outcome.request.durationMs)} · {fmtMs(outcome.request.firstTokenLatencyMs)}</div>
                  </div>
                  <div className="svc-result-item" style={{ gridColumn: '1 / -1' }}>
                    <div className="svc-result-label">路由依据</div>
                    <div className="svc-result-value">{outcome.request.routeBasis}</div>
                  </div>
                  {outcome.request.error && (
                    <div className="svc-result-item" style={{ gridColumn: '1 / -1' }}>
                      <div className="svc-result-label">异常说明</div>
                      <div className="svc-result-value v3-text-err">{outcome.request.error}</div>
                    </div>
                  )}
                </div>
              )}

              <div className="svc-result-foot">
                <span className="v3-help">请求时间 {fmtDateTime(outcome.request.timestamp)} · 请求 ID {outcome.request.id}</span>
                <button
                  className="v3-link"
                  data-testid="btn-trial-view-request"
                  onClick={() => navigate(`/services/requests?id=${encodeURIComponent(outcome.request.id)}`)}
                >
                  在请求记录中查看 <Icon name="arrow-right" size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}