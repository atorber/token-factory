// M1 页面共享 UI：分页列表 hook、幂等写 hook、高风险确认、演示标签、命中率零分母约定。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { genIdempotencyKey } from '../api';
import { m1List, m1Write, errText } from './client';
import {
  isConflict, isForbidden, isNotFound, isRateLimited, isUnavailable,
} from './client';

/* ---------------- 分页列表 hook：cursor/limit，筛选变化自动重置 ---------------- */

export function usePagedList<T>(
  path: string,
  params: Record<string, string | number | undefined> = {}
) {
  const [items, setItems] = useState<T[] | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const cursorRef = useRef('');
  const paramsKey = JSON.stringify(params);

  const load = useCallback(async (reset: boolean) => {
    setLoading(true);
    setErr('');
    try {
      const r = await m1List<T>(path, { ...params, cursor: reset ? '' : cursorRef.current, limit: 50 });
      setItems(prev => reset ? r.items : [...(prev || []), ...r.items]);
      cursorRef.current = r.nextCursor || '';
      setHasMore(!!r.nextCursor);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setLoading(false);
    }
    // 依赖 paramsKey 而非 params 对象，避免每帧重建。
  }, [path, paramsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load(true); }, [load]);

  return {
    items, err, loading, hasMore,
    reload: useCallback(() => load(true), [load]),
    loadMore: useCallback(() => load(false), [load]),
  };
}

/* ---------------- 幂等写 hook：生成/重试复用/成功清除 ---------------- */

export function useM1Write() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const keyRef = useRef('');

  const run = useCallback(async (fn: (key: string) => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    if (!keyRef.current) keyRef.current = genIdempotencyKey();
    try {
      await fn(keyRef.current);
      keyRef.current = ''; // 成功清除，允许下一次新写
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  // 409/明确放弃时重置槽，人工重试生成新业务键。
  const reset = useCallback(() => { keyRef.current = ''; }, []);

  return { busy, run, reset };
}

/** 写操作入口：自动附加 Idempotency-Key 与 If-Match，分类处理冲突/可重试错误。 */
export async function writeRouted<T>(
  path: string,
  body: unknown,
  opts: { ifMatch?: number; slot: { get: () => string } },
  notify: (m: string, t?: 'ok' | 'err' | 'warn') => void,
  onConflict?: () => void
): Promise<T | null> {
  try {
    return await m1Write<T>(path, body, { ifMatch: opts.ifMatch, idempotencyKey: opts.slot.get() });
  } catch (e) {
    if (isConflict(e)) {
      // 409：保留原 key，交由页面刷新后人工重试（内容变化需新键，由调用方 reset）。
      notify(`${errText(e)}（已保留草稿，请刷新后人工重试）`, 'warn');
      onConflict?.();
    } else if (isForbidden(e)) {
      notify('无权执行此操作：' + errText(e), 'err');
    } else if (isRateLimited(e) || isUnavailable(e)) {
      notify(errText(e) + '（可稍后重试，将复用业务键）', 'warn');
    } else if (isNotFound(e)) {
      notify(errText(e), 'err');
    } else {
      notify(errText(e), 'err');
    }
    return null;
  }
}

/* ---------------- 演示与约定标签 ---------------- */

const TAG_TONES: Record<string, 'ghost' | 'warn' | 'info' | 'brand' | 'ok' | 'err'> = {
  mock: 'info', estimate: 'warn', missing: 'ghost', empty: 'ghost', fresh: 'ok',
};

/** 标签：模拟 / 暂估 / 缺测 / 无样本 / 认证 等。 */
export function M1Tag({ kind, text }: { kind: string; text?: string }) {
  const tone = TAG_TONES[kind] || 'ghost';
  const label = text || { mock: '模拟数据', estimate: '暂估', missing: '缺测', empty: '无样本', fresh: '已认证' }[kind] || kind;
  return <span className={`tag ${tone}`}>{label}</span>;
}

/** 实测命中率展示：零输入 → 无样本；缺测(unknown/空) → 缺测；否则百分比。 */
export function hitRatioText(measured: string | undefined, inputZero: boolean): React.ReactNode {
  if (inputZero) return <M1Tag kind="empty" />;
  if (measured === undefined || measured === '' || measured === 'unknown') return <M1Tag kind="missing" />;
  const pct = (Number(measured) * 100).toFixed(1) + '%';
  return <span className="mono">{pct}</span>;
}

/** 十进制字符串安全转数字（金额/系数）。 */
export const num = (v: string | number | undefined): number => {
  if (v === undefined || v === null || v === '') return NaN;
  const n = Number(v);
  return Number.isNaN(n) ? NaN : n;
};

/** 金额展示。 */
export const money = (v: string | undefined, currency: string = 'CNY') =>
  v === undefined ? '-' : `¥${Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;

/* ---------------- 页面头 ---------------- */

export function M1Head({ title, desc, actions }: { title: string; desc: string; actions?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <div className="ph-t">{title}</div>
        <div className="ph-d">{desc}</div>
      </div>
      {actions && <div className="ph-a">{actions}</div>}
    </div>
  );
}

/* ---------------- 空态与错误态 ---------------- */

export function EmptyBox({ icon = '📭', title, desc, action }: { icon?: string; title: string; desc?: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="ei">{icon}</div>
      <div className="et">{title}</div>
      {desc && <div className="sub">{desc}</div>}
      {action && <div className="mt12">{action}</div>}
    </div>
  );
}

/** 错误态：401/403/404/409/422/429/503 均给出明确提示，不吞错。 */
export function ErrorBox({ err, retry, onRetry }: { err?: string | null; retry?: boolean; onRetry?: () => void }) {
  if (!err) return null;
  const retryable = retry && onRetry;
  return (
    <div className="alert warn">
      <span className="ai">⚠️</span>
      <div>
        <div>{err}</div>
        {retryable && (
          <button className="link mt8" onClick={onRetry}>重试</button>
        )}
      </div>
    </div>
  );
}

/* ---------------- 高风险确认 ---------------- */

export interface RiskAction {
  action: string;
  impacts: string[];
  confirmLabel: string;
}

export function RiskModal({
  open, risk, reason, busy, onReason, onClose, onConfirm,
}: {
  open: boolean;
  risk: RiskAction | null;
  reason: string;
  busy: boolean;
  onReason: (r: string) => void;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  if (!risk) return null;
  const canSubmit = reason.trim().length > 0 && !busy;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal sm" onClick={e => e.stopPropagation()}>
        <div className="modal-h">
          <span className="mt">高风险操作确认</span>
          <button className="mx" onClick={onClose}>✕</button>
        </div>
        <div className="modal-b">
          <div className="sub mb8">即将执行</div>
          <div className="cell-main mb12">{risk.action}</div>
          <div className="sub mb8">影响范围</div>
          <ul style={{ paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: 'var(--t2)' }}>
            {risk.impacts.map((im, i) => <li key={i}>{im}</li>)}
          </ul>
          <div className="sub mt12 mb8">操作原因（必填，写入审计）</div>
          <textarea
            className="inp w-full"
            rows={3}
            placeholder="说明本次操作的业务原因"
            value={reason}
            onChange={e => onReason(e.target.value)}
            autoFocus
          />
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn danger" disabled={!canSubmit} onClick={() => onConfirm(reason)}>{risk.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 步骤进度（产线状态机） ---------------- */

export function StatusSteps({ steps, current }: { steps: { key: string; label: string }[]; current: string }) {
  const curIdx = steps.findIndex(s => s.key === current);
  return (
    <div className="steps">
      {steps.map((s, i) => {
        const done = curIdx >= 0 && i < curIdx;
        const on = i === curIdx;
        return (
          <React.Fragment key={s.key}>
            {i > 0 && <span className={`step-line ${done || on ? 'done' : ''}`} />}
            <span className={`step ${done ? 'done' : on ? 'on' : ''}`}>
              <span className="sn">{done ? '✓' : i + 1}</span>
              {s.label}
            </span>
          </React.Fragment>
        );
      })}
    </div>
  );
}