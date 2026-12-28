// 节点接管视图（可嵌入算力池节点行，或独立展示）：接管状态 / Agent / 凭据引用 /
// 初始化进度 / 任务详情。读面以 GET /api/v2/nodes/{nodeId}/takeover 获取（fleet
// 权限裁剪投影：仅引用别名，无秘密/原始凭据）；该端点未接线（404/403/503）时退回
// 旧的 /operations 推导并保持空态降级，绝不白屏。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { safeGet, takeoverDetail } from './client';
import { Operation, TakeoverDetail, BindingView, BootstrapView } from './types';
import { C21Empty, SimNote, V21Tag, fmtTime, kindLabel } from './common';

/** 接管初始化固定步骤顺序（与 fleet.BootstrapSteps 对齐）。 */
const BOOTSTRAP_STEPS: { key: string; label: string }[] = [
  { key: 'connect', label: '连接检查' },
  { key: 'verify_identity', label: '核对主机身份' },
  { key: 'install_agent', label: '安装 Agent' },
  { key: 'issue_bootstrap_cred', label: '签发引导凭据' },
  { key: 'register_agent', label: '注册 Agent' },
  { key: 'revoke_bootstrap_cred', label: '撤销引导凭据' },
];

/** 由该节点的运维任务推导接管状态（无任务时回退 unmanaged，用于读面未接线降级）。 */
export function takeoverStateOf(ops: Operation[]): string {
  let latest: Operation | null = null;
  for (const op of ops) if (!latest || op.createdAt >= latest.createdAt) latest = op;
  if (!latest) return 'unmanaged';
  switch (latest.status) {
    case 'succeeded': return 'managed';
    case 'running':
    case 'queued': return 'initializing';
    case 'reconcile': return 'pending_reg';
    default: return 'unmanaged';
  }
}

/** 复用算力池节点行内的接管状态标签（传入该节点的任务列表）。 */
export function TakeoverStateTag({ ops }: { ops: Operation[] }) {
  return <V21Tag status={takeoverStateOf(ops)} />;
}

/** 单一字段行（Agent 卡片用，缺省显示「—」）。 */
function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <>
      <span>{label}</span>
      <span>{value ?? '—'}</span>
    </>
  );
}

export function NodeTakeoverPanel({ nodeId, notify }: { nodeId: string; notify: PageProps['notify'] }) {
  const [detail, setDetail] = useState<TakeoverDetail | null>(null);
  // 读面未接线时的降级数据（沿用旧 /operations 推导）。
  const [fallbackOps, setFallbackOps] = useState<Operation[]>([]);
  const [readStatus, setReadStatus] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await takeoverDetail(nodeId);
    if (r.ok && r.data) {
      setDetail(r.data);
      setReadStatus(200);
      setFallbackOps([]);
    } else {
      setDetail(null);
      setReadStatus(r.status);
      // 降级：读面未接线（404/403/503）→ 退回 /operations 推导接管状态与任务。
      const o = await safeGet<{ items: Operation[] }>('/api/v2/operations');
      if (o.ok && Array.isArray(o.data?.items)) {
        setFallbackOps(o.data.items.filter(op => (op.targetRefs || []).some(t => t.id === nodeId)));
      } else {
        setFallbackOps([]);
      }
    }
    setLoading(false);
  }, [nodeId]);

  useEffect(() => { void load(); }, [load]);

  const binding: BindingView | null = detail?.binding ?? null;
  const bootstrap: BootstrapView | null = detail?.bootstrap ?? null;
  // 已接线时用读面返回的 state/health；未接线时退回任务推导 + 「—」。
  const state = detail ? detail.state : takeoverStateOf(fallbackOps);
  const health = detail ? detail.health : undefined;
  const ops = detail ? (detail.operations ?? []) : fallbackOps;

  const latest = useMemo(() => {
    let l: Operation | null = null;
    for (const op of ops) if (!l || op.createdAt >= l.createdAt) l = op;
    return l;
  }, [ops]);

  return (
    <div>
      <div className="flex-c gap8 mb12" style={{ flexWrap: 'wrap' }}>
        <span className="cell-main">节点 {nodeId}</span>
        <span className="sub">接管状态</span>
        <V21Tag status={state} />
        {health && (
          <>
            <span className="sub">健康</span>
            <V21Tag status={health} />
          </>
        )}
        {latest && (
          <>
            <span className="sub">最近任务</span>
            <span className="tag brand">{kindLabel(latest.kind)}</span>
            <span className="sub">{fmtTime(latest.createdAt)}</span>
          </>
        )}
      </div>

      <div className="grid2" style={{ gap: 12 }}>
        <div className="card">
          <div className="card-h"><span className="ct">Agent 与凭据引用</span></div>
          <div className="card-b">
            <div className="sub" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13 }}>
              <Field label="Agent ID" value={binding?.agentId} />
              <Field label="代次" value={binding ? String(binding.generation) : undefined} />
              <Field label="版本" value={binding?.version} />
              <Field label="凭据引用 / 证书" value={binding?.certRef} />
              <Field label="最近心跳" value={binding?.lastSeen ? fmtTime(binding.lastSeen) : undefined} />
              <Field label="主机指纹" value={binding?.hostFingerprint} />
            </div>
            <div className="sub" style={{ marginTop: 10 }}>
              代理/凭据读面连接后展示；仅引用别名，管理地址与原始凭据不落库、不回传。
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-h"><span className="ct">初始化进度</span></div>
          <div className="card-b">
            {BOOTSTRAP_STEPS.map((s, i) => {
              const done = bootstrap ? bootstrap.completedSteps.includes(s.key) : false;
              const failed = bootstrap?.failedStep === s.key;
              return (
                <div key={s.key} className="flex-c" style={{ gap: 8, marginBottom: 6 }}>
                  <span className="sub" style={{ width: 20 }}>{i + 1}</span>
                  <span style={{ flex: 1 }}>{s.label}</span>
                  {bootstrap ? (
                    failed
                      ? <span className="tag err"><i className="dot" />失败</span>
                      : done
                        ? <span className="tag ok"><i className="dot" />已完成</span>
                        : <span className="tag ghost"><i className="dot" />待执行</span>
                  ) : <span className="tag ghost"><i className="dot" />—</span>}
                </div>
              );
            })}
            <div className="sub" style={{ marginTop: 8 }}>
              {bootstrap ? '初始化检查点由 BootstrapState 持久化，中断后从最后核实步骤续跑。' : '初始化检查点读面未接线，此处按「—」降级。'}
            </div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-h"><span className="ct">任务详情（{ops.length}）</span></div>
        <div className="card-b np">
          {loading ? <C21Empty title="正在加载…" />
            : ops.length ? (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>任务号</th><th>来源</th><th>版本</th><th>状态</th><th>发起时间</th></tr></thead>
                  <tbody>
                    {ops.map(op => (
                      <tr key={op.id}>
                        <td>{op.id}</td>
                        <td>{kindLabel(op.kind)}</td>
                        <td>{op.desiredVersion || '—'}</td>
                        <td><V21Tag status={op.status} /></td>
                        <td>{fmtTime(op.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <C21Empty title="暂无任务" desc={readStatus > 0 ? `接读面未接线或无权访问（${readStatus}），已降级为空态。` : '该节点暂无接管/隔离/升级等运维任务。'} />}
        </div>
      </div>

      <SimNote />
    </div>
  );
}

/** 独立节点接管页头（供集成侧把本视图挂到算力池节点详情抽屉）。 */
export function NodeTakeoverView({ nodeId, notify, onBack }: { nodeId: string; notify: PageProps['notify']; onBack?: () => void }) {
  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 12 }}>
        {onBack && <button type="button" className="btn" onClick={onBack}>← 返回节点</button>}
        <span className="sub">节点接管 · Agent · 凭据引用 · 初始化进度 · 任务详情</span>
      </div>
      <NodeTakeoverPanel nodeId={nodeId} notify={notify} />
    </div>
  );
}