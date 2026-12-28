// 运维任务 /compute/operations：任务号/来源/目标/版本/进度/耗时/发起人；
// 详情步骤时间线与脱敏回执；取消未执行、核对、重试失败节点、查看补偿。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { safeGet, v21Write, friendlyError, newIdem } from './client';
import { Operation, ChildTask } from './types';
import {
  C21Head, C21Empty, C21Error, V21Tag, SimNote, fmtTime, fmtDur,
  stickyNameStyle, stickyActStyle, statusInfo, kindLabel,
} from './common';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

function progressOf(op: Operation): { done: number; total: number } {
  const children = op.children || [];
  const done = children.filter(c => TERMINAL.has(c.status)).length;
  return { done, total: children.length };
}

/** 运行/排队但已过 deadline → 结果待核对。 */
function isTimeout(c: ChildTask): boolean {
  if (!c.deadline) return false;
  const d = new Date(c.deadline).getTime();
  if (Number.isNaN(d)) return false;
  return Date.now() > d && (c.status === 'running' || c.status === 'queued');
}

function targetsText(op: Operation): string {
  return (op.targetRefs || []).map(t => `${t.kind === 'node' ? '节点' : t.kind} ${t.id}`).join('、') || '—';
}

export function ComputeOperationsPage({ notify, can }: PageProps) {
  const canRetry = !can || can('operation.retry');
  const canCancel = !can || can('operation.cancel');
  const canReconcile = !can || can('operation.reconcile');
  const canCreate = !can || can('operation.create');

  const [items, setItems] = useState<Operation[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<Operation | null>(null);
  const [compOpen, setCompOpen] = useState<Operation | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    const r = await safeGet<{ items: Operation[] }>('/api/v2/operations');
    if (r.ok) setItems(Array.isArray(r.data?.items) ? r.data.items : []);
    else if (r.status > 0) setErr('运维任务未接线或当前无访问权限（' + r.status + '）');
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => items.filter(op => {
    if (q.trim() && !(`${op.id || ''} ${op.kind || ''} ${targetsText(op)}`.toLowerCase().includes(q.trim().toLowerCase()))) return false;
    if (fStatus && op.status !== fStatus) return false;
    return true;
  }), [items, q, fStatus]);

  const act = async (op: Operation, action: 'retry' | 'cancel' | 'reconcile', label: string) => {
    try {
      const updated = await v21Write<Operation>(`/api/v2/operations/${op.id}/${action}`, {}, { idempotencyKey: newIdem() });
      notify(`${label}已提交`, 'ok');
      setDetail(updated || op || null);
      await load();
    } catch (e) { notify(friendlyError(e), 'err'); }
  };

  return (
    <div>
      <C21Head
        title="运维任务"
        desc="查看节点接管、隔离、升级等运维任务的步骤与脱敏回执；执行超时或无证据显示「结果待核对」。"
        actions={
          <button type="button" className="btn pri" disabled={!canCreate} onClick={() => setCreateOpen(true)}
            title={canCreate ? '' : '需要 operation.create 权限'}>发起任务</button>
        }
      />

      <div className="toolbar">
        <input className="inp" style={{ minWidth: 220 }} placeholder="搜索任务号 / 来源 / 目标" value={q} onChange={e => setQ(e.target.value)} aria-label="搜索任务" />
        <select className="inp" value={fStatus} onChange={e => setFStatus(e.target.value)} aria-label="按状态筛选">
          <option value="">全部状态</option>
          {['queued', 'running', 'succeeded', 'failed', 'partial', 'reconcile', 'cancelled'].map(s => <option key={s} value={s}>{statusInfo(s).label}</option>)}
        </select>
        <span className="sp" />
        <button type="button" className="btn" onClick={() => void load()}>刷新</button>
      </div>

      {err && <C21Error err={err} onRetry={() => void load()} />}

      <div className="card">
        <div className="card-b np">
          {loading ? <C21Empty title="正在加载…" />
            : filtered.length === 0 ? (
              <C21Empty
                title={err ? '运维任务数据未接入' : '暂无运维任务'}
                desc={err ? '后端 /operations 未接线，已降级为空态。' : '可点击右上角「发起任务」创建首个接管/隔离任务。'}
                action={!err ? <button type="button" className="btn" disabled={!canCreate} onClick={() => setCreateOpen(true)}>发起任务</button> : undefined}
              />
            ) : (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={stickyNameStyle}>任务号</th>
                      <th>来源</th>
                      <th>目标</th>
                      <th>版本</th>
                      <th className="num">进度</th>
                      <th>耗时</th>
                      <th>发起人</th>
                      <th>状态</th>
                      <th style={stickyActStyle}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(op => {
                      const p = progressOf(op);
                      return (
                        <tr key={op.id}>
                          <td style={{ ...stickyNameStyle, cursor: 'pointer' }} onClick={() => setDetail(op)}>
                            {op.id}<div className="sub">{fmtTime(op.createdAt)}</div>
                          </td>
                          <td>{kindLabel(op.kind)}</td>
                          <td>{targetsText(op)}</td>
                          <td>{op.desiredVersion || '—'}</td>
                          <td className="num">{p.total ? `${p.done}/${p.total}` : '—'}</td>
                          <td>{fmtDur(op.createdAt, op.updatedAt)}</td>
                          <td>{op.actorId || '—'}</td>
                          <td><V21Tag status={op.status} /></td>
                          <td style={stickyActStyle}>
                            <button type="button" className="link" onClick={() => setDetail(op)}>详情</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>

      <CreateOperationModal open={createOpen} notify={notify} can={canCreate}
        onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); void load(); }} />
      {detail && (
        <OperationDrawer op={detail} notify={notify} canRetry={canRetry} canCancel={canCancel} canReconcile={canReconcile}
          onClose={() => setDetail(null)} onAct={act} onComp={(op) => setCompOpen(op)} onReload={() => void load()} />
      )}
      {compOpen && <CompensationModal op={compOpen} onClose={() => setCompOpen(null)} />}
      <SimNote />
    </div>
  );
}

/* ==================== 发起任务 ==================== */

function CreateOperationModal({ open, notify, can, onClose, onDone }: {
  open: boolean; notify: PageProps['notify']; can: boolean; onClose: () => void; onDone: () => void;
}) {
  const [form, setForm] = useState({ kind: 'takeover', desiredVersion: '', deadline: '', targetRefs: '' });
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const targetRefs = form.targetRefs.split(',').map(s => s.trim()).filter(Boolean).map(id => ({ kind: 'node', id }));
    if (!targetRefs.length) { notify('请填写目标节点', 'warn'); return; }
    setBusy(true);
    try {
      await v21Write('/api/v2/node-operations', {
        kind: form.kind,
        desiredVersion: form.desiredVersion.trim() || undefined,
        deadline: form.deadline.trim() || undefined,
        targetRefs,
      }, { idempotencyKey: newIdem() });
      notify('任务已发起（同步执行完成）', 'ok');
      setForm({ kind: 'takeover', desiredVersion: '', deadline: '', targetRefs: '' });
      onDone();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">发起运维任务</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="form-grid">
            <div><div className="sub mb8">来源（任务类型）</div>
              <select className="inp w-full" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>
                {[['takeover', '接管'], ['bootstrap', '初始化'], ['register', '注册'], ['isolate', '隔离'], ['upgrade', '升级'], ['drain', '排空'], ['join', '入群'], ['leave', '退群'], ['reinstall', '重装']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div><div className="sub mb8">目标版本（可选）</div><input className="inp w-full" value={form.desiredVersion} onChange={e => setForm({ ...form, desiredVersion: e.target.value })} placeholder="如 v2" /></div>
            <div><div className="sub mb8">截止时间（可选，超时显示结果待核对）</div><input className="inp w-full" value={form.deadline} onChange={e => setForm({ ...form, deadline: e.target.value })} placeholder="RFC3339，如 2027-01-01T00:00:00Z" /></div>
            <div style={{ gridColumn: '1 / -1' }}><div className="sub mb8">目标节点（逗号分隔）</div><input className="inp w-full" value={form.targetRefs} onChange={e => setForm({ ...form, targetRefs: e.target.value })} placeholder="如 node-n1,node-n2" /></div>
          </div>
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn pri" disabled={busy || !can} onClick={submit}>{busy ? '提交中…' : '发起'}</button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 任务详情抽屉 ==================== */

function OperationDrawer({ op, notify, canRetry, canCancel, canReconcile, onClose, onAct, onComp, onReload }: {
  op: Operation; notify: PageProps['notify'];
  canRetry: boolean; canCancel: boolean; canReconcile: boolean;
  onClose: () => void;
  onAct: (op: Operation, action: 'retry' | 'cancel' | 'reconcile', label: string) => void;
  onComp: (op: Operation) => void;
  onReload: () => void;
}) {
  const children = op.children || [];
  const hasQueued = children.some(c => c.status === 'queued');
  const hasRetryable = children.some(c => c.status === 'failed' || c.status === 'reconcile');
  const hasExecuted = children.some(c => TERMINAL.has(c.status) && c.status !== 'cancelled');

  return (
    <div className="drawer-mask" onClick={onClose}>
      <aside className="drawer" onClick={e => e.stopPropagation()}>
        <div className="drawer-h">
          <span className="mt">任务详情</span>
          <button type="button" className="mx" onClick={onClose}>✕</button>
        </div>
        <div className="drawer-b">
          <div className="flex-c gap8 mb12" style={{ flexWrap: 'wrap' }}>
            <span className="cell-main">{op.id}</span>
            <V21Tag status={op.status} />
            <span className="tag brand">{kindLabel(op.kind)}</span>
          </div>

          <div className="sub" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13, marginBottom: 16 }}>
            <span>目标</span><span>{targetsText(op)}</span>
            <span>版本</span><span>{op.desiredVersion || '—'}</span>
            <span>发起人</span><span>{op.actorId || '—'}</span>
            <span>发起时间</span><span>{fmtTime(op.createdAt)}</span>
            <span>截止时间</span><span>{op.deadline ? fmtTime(op.deadline) : '—'}</span>
            <span>耗时</span><span>{fmtDur(op.createdAt, op.updatedAt)}</span>
            {op.errorCode ? <><span>错误码</span><span>{op.errorCode}</span></> : null}
          </div>

          <div className="sub mb8">步骤时间线（每目标一个子任务）</div>
          {children.length ? (
            <div className="tbl-wrap" style={{ border: '1px solid var(--line2)', borderRadius: 8 }}>
              <table className="tbl">
                <thead>
                  <tr><th>目标</th><th>步骤</th><th className="num">尝试</th><th>状态</th><th>脱敏回执（外部键）</th></tr>
                </thead>
                <tbody>
                  {children.map(c => (
                    <tr key={c.id}>
                      <td>{c.target}</td>
                      <td>{kindLabel(c.step)}</td>
                      <td className="num">{c.attempt}</td>
                      <td>{isTimeout(c) ? <V21Tag status="reconcile" label="结果待核对" /> : <V21Tag status={c.status} />}</td>
                      <td><span className="sub" style={{ wordBreak: 'break-all' }}>{c.externalRef || '—'}</span>{c.errorCode ? <span className="sub" style={{ marginLeft: 6 }}>（{c.errorCode}）</span> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <C21Empty title="暂无步骤" desc="任务发起后按目标生成子任务步骤。" />}
        </div>
        <div className="drawer-f">
          {hasExecuted && <button type="button" className="btn" onClick={() => onComp(op)}>查看补偿</button>}
          {canRetry && hasRetryable && <button type="button" className="btn" onClick={() => onAct(op, 'retry', '重试失败节点')}>重试失败节点</button>}
          {canCancel && hasQueued && <button type="button" className="btn" onClick={() => onAct(op, 'cancel', '取消未执行')}>取消未执行</button>}
          {canReconcile && <button type="button" className="btn" onClick={() => onAct(op, 'reconcile', '核对')}>核对</button>}
          <button type="button" className="btn" onClick={() => { onReload(); onClose(); }}>关闭</button>
        </div>
      </aside>
    </div>
  );
}

/* ==================== 补偿提示 ==================== */

function CompensationModal({ op, onClose }: { op: Operation; onClose: () => void }) {
  const executed = (op.children || []).filter(c => TERMINAL.has(c.status) && c.status !== 'cancelled');
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal sm" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">补偿说明</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="sub">已执行步骤（{executed.length}）须补偿或人工接管，接口取消仅作用于未执行步骤。</div>
          <ul style={{ paddingLeft: 18, fontSize: 13, lineHeight: 1.8, color: 'var(--t2)', marginTop: 8 }}>
            {executed.map(c => <li key={c.id}>{c.target} · {kindLabel(c.step)} · {c.status === 'succeeded' ? '成功' : c.status === 'failed' ? '失败' : '结果待核对'}</li>)}
          </ul>
          <div className="sub" style={{ marginTop: 8 }}>补偿执行结果以外部回执为准，无证据不释放。</div>
        </div>
        <div className="modal-f"><button className="btn" onClick={onClose}>知道了</button></div>
      </div>
    </div>
  );
}