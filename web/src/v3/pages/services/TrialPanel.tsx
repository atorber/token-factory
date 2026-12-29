import React, { useEffect, useRef, useState } from 'react';
import { useV3Store } from '../../mock';
import type { RequestRecord } from '../../mock';
import { filterAppsForIdentity, filterServicesForIdentity, authorizedServiceIds } from '../../permissions';
import { AlertBar, EmptyState, LoadingButton, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtMs, fmtPercent } from '../../format';
import {
  POLICY_LABELS, copyText, fmtDateTime, keyStatusLabel, lineChipLabel,
  Field, requestStatusMeta, serviceModelShort,
} from './shared';

interface TrialSubmission {
  appId: string;
  serviceId: string;
  requestNo: string;
  prompt: string;
  keyValue?: string;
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
  /** 固定应用（P13 应用详情）；不传时可在当前身份可见应用中选择（P12）。 */
  fixedAppId?: string;
  /** 默认选中的服务（P12 当前服务）。 */
  defaultServiceId?: string;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}

export function TrialPanel({ fixedAppId, defaultServiceId, navigate, notify }: TrialPanelProps) {
  const { state, identity, actions, selectors } = useV3Store();

  const appsVisible = filterAppsForIdentity(state, identity, state.apps);
  const apps = fixedAppId ? appsVisible.filter((a) => a.id === fixedAppId) : appsVisible;
  const servicesAllowed = filterServicesForIdentity(state, identity, state.services);
  let svcOptions = servicesAllowed;
  if (fixedAppId) {
    const authorized = authorizedServiceIds(state, fixedAppId);
    svcOptions = servicesAllowed.filter((s) => authorized.includes(s.id));
  }
  const appKey = apps.map((a) => a.id).join(',');
  const svcKey = svcOptions.map((s) => s.id).join(',');

  const pickInitialApp = () => fixedAppId || apps[0]?.id || '';
  const pickInitialService = () => {
    if (defaultServiceId && svcOptions.some((s) => s.id === defaultServiceId)) return defaultServiceId;
    return svcOptions[0]?.id || '';
  };

  const [appId, setAppId] = useState<string>(pickInitialApp);
  const [serviceId, setServiceId] = useState<string>(pickInitialService);
  const [prompt, setPrompt] = useState<string>(state.formExamples.prompt || '');
  const [keyChoice, setKeyChoice] = useState<string>('auto');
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

  // 固定应用变化 / 可见范围变化时纠正选择
  useEffect(() => {
    if (fixedAppId && appId !== fixedAppId) setAppId(fixedAppId);
    else if (apps.length && !apps.some((a) => a.id === appId)) setAppId(apps[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appKey, fixedAppId]);

  useEffect(() => {
    if (svcOptions.length && !svcOptions.some((s) => s.id === serviceId)) {
      const next = defaultServiceId && svcOptions.some((s) => s.id === defaultServiceId) ? defaultServiceId : svcOptions[0].id;
      setServiceId(next);
    }
    if (!svcOptions.length && serviceId) setServiceId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svcKey]);

  const selectedApp = state.apps.find((a) => a.id === appId);
  const selectedService = state.services.find((s) => s.id === serviceId);
  const keys = selectedApp?.keys || [];

  useEffect(() => {
    if (keyChoice !== 'auto' && !keys.some((k) => k.id === keyChoice)) setKeyChoice('auto');
  }, [appKey, keyChoice, keys]);

  const resetOutcome = () => {
    clearTimer();
    setOutcome(null);
    setError('');
    setStreamText('');
    setReplayNote('');
    setBusy(false);
    setSending(false);
    setLastSubmit(null);
    setKeyChoice('auto');
  };

  const handleSend = async () => {
    if (busy || sending) return;
    setError('');
    setReplayNote('');
    if (!appId) {
      setError('请选择应用');
      return;
    }
    if (!serviceId) {
      setError('请选择模型服务');
      return;
    }
    if (!prompt.trim()) {
      setError('请输入提示词后再发送');
      return;
    }
    const keyRec = keyChoice === 'auto' ? null : keys.find((k) => k.id === keyChoice);
    const sample = state.config.sampleRequest;
    const submission: TrialSubmission = {
      appId,
      serviceId,
      requestNo: makeRequestNo(),
      prompt: prompt.trim(),
      keyValue: keyRec?.value,
      inputTokens: sample.inputTokens,
      hitTokens: sample.hitTokens,
      outputTokens: sample.outputTokens,
    };
    setBusy(true);
    setOutcome(null);
    setStreamText('');
    try {
      const res = actions.simulateCall({
        appId: submission.appId,
        serviceId: submission.serviceId,
        requestNo: submission.requestNo,
        prompt: submission.prompt,
        key: submission.keyValue,
        inputTokens: submission.inputTokens,
        hitTokens: submission.hitTokens,
        outputTokens: submission.outputTokens,
        streaming: true,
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
      const res = actions.simulateCall({
        appId: sub.appId,
        serviceId: sub.serviceId,
        requestNo: sub.requestNo,
        prompt: sub.prompt,
        key: sub.keyValue,
        inputTokens: sub.inputTokens,
        hitTokens: sub.hitTokens,
        outputTokens: sub.outputTokens,
        streaming: true,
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

  if (!apps.length || !svcOptions.length) {
    return (
      <AlertBar tone="warn">
        {fixedAppId
          ? '该应用当前没有有效服务授权，无法在线体验；请联系平台运营在业务应用中授权已启用的模型服务。'
          : identity === 'appowner'
            ? '当前没有有效的服务授权（可能已被撤销或过期），不能在线体验；仅可查看本应用、请求与用量记录。'
            : '当前没有可体验的模型服务，请先创建服务、绑定产线并启用。'}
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

  return (
    <div className="svc-trial">
      <div className="svc-card svc-trial-form">
        <div className="v3-form-grid">
          <Field label="选择应用" help={fixedAppId ? '当前应用固定为详情对象' : identity === 'appowner' ? '仅可选择本人负责的应用' : '综合操作员可选择任意应用以验证未授权等失败原因'}>
            <select
              className="v3-select"
              data-testid="trial-app-select"
              value={appId}
              disabled={!!fixedAppId}
              onChange={(e) => {
                setAppId(e.target.value);
                resetOutcome();
              }}
            >
              {apps.map((a) => (
                <option key={a.id} value={a.id}>{a.id} · {a.name}（{a.dept}）</option>
              ))}
            </select>
          </Field>
          <Field
            label="选择模型服务"
            help={selectedService ? (
              <span>
                调用标识 <code className="v3-code">{selectedService.callId}</code> · {selectedService.status === 'enabled' ? '已启用' : '未启用（调用将被拒绝）'}
                {line ? '' : ''}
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
          <Field label="API Key（可选）" full help="默认使用应用下启用中的 Key；选择已禁用/已轮换的 Key 可验证 Key 禁用失败原因。完整 Key 不在此展示。">
            <select
              className="v3-select"
              data-testid="trial-key-select"
              value={keyChoice}
              onChange={(e) => setKeyChoice(e.target.value)}
            >
              <option value="auto">自动选择启用中的 Key</option>
              {keys.map((k) => (
                <option key={k.id} value={k.id}>尾号 {k.tail} · {k.name}（{keyStatusLabel(k.status)}）</option>
              ))}
            </select>
          </Field>
          <Field
            label="提示词"
            required
            full
            help={`样例请求用量：输入 ${fmtInt(sample.inputTokens)} / 命中 ${fmtInt(sample.hitTokens)} / 输出 ${fmtInt(sample.outputTokens)} Token（命中已含在输入内）。模拟响应逐段出现，发送期间按钮锁定。`}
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
            disabled={!appId || !serviceId}
            onClick={handleSend}
          >
            <Icon name="send" size={15} /> 发送（流式模拟）
          </LoadingButton>
          <span className="v3-help">
            当前服务：{selectedService ? `${selectedService.id} ${selectedService.displayName}` : '—'}
            {model ? ` · ${model.name} ${ver?.version || selectedService?.versionId || ''}` : ''}
          </span>
        </div>
        {error && <div className="v3-mt-12" data-testid="trial-error"><AlertBar tone="err">{error}</AlertBar></div>}
      </div>

      {!lastSubmit && !outcome && (
        <div className="svc-card v3-mt-12">
          <EmptyState
            icon="send"
            title="在线体验（模拟）"
            desc={<span>选择应用与已授权服务，输入提示词并发送。响应将逐段模拟流式出现，结束后展示实际产线、输入/命中/输出用量与追踪号，并写入请求记录。发送中锁定按钮，可“重放同请求号”验证去重不重复计量。</span>}
          />
        </div>
      )}

      {(lastSubmit || outcome) && (
        <div className="svc-chat v3-mt-12">
          {lastSubmit && (
            <div className="svc-chat-row user">
              <div className="svc-chat-avatar">应用</div>
              <div className="svc-bubble-user">
                <div className="svc-bubble-meta">{lastSubmit.appId} · {lastSubmit.serviceId} · 请求号 {lastSubmit.requestNo}</div>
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
                    <span>鉴权</span><span>{outcome.request.authInfo || '—'}</span>
                    <span>限流</span><span>{outcome.request.throttleInfo || '—'}</span>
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
                    <div className="svc-result-label">计费总 Token</div>
                    <div className="svc-result-value v3-num">{fmtInt(outcome.request.inputTokens + outcome.request.outputTokens)}</div>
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