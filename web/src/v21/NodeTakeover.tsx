// 节点接管视图（可嵌入算力池节点行，或独立展示）：接管状态 / Agent / 凭据引用 /
// 初始化进度 / 任务详情。代理/凭据读面在 fleet 侧暂无 HTTP 读接口（GetBinding 等
// 仅服务内方法），此处以真实运维任务推导接管状态，其余字段按「—」降级并显式标注。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { safeGet } from './client';
import { Operation } from './types';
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

/** 由该节点的运维任务推导接管状态（无任务时回退 unmanaged）。 */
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

export function NodeTakeoverPanel({ nodeId, notify }: { nodeId: string; notify: PageProps['notify'] }) {
  const [ops, setOps] = useState<Operation[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await safeGet<{ items: Operation[] }>('/api/v2/operations');
    if (r.ok && Array.isArray(r.data?.items)) {
      const all = r.data.items;
      setOps(all.filter(op => (op.targetRefs || []).some(t => t.id === nodeId)));
    } else {
      setOps([]);
    }
    setLoading(false);
  }, [nodeId]);

  useEffect(() => { void load(); }, [load]);

  const state = takeoverStateOf(ops);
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
              <span>Agent ID</span><span>—</span>
              <span>代次</span><span>—</span>
              <span>版本</span><span>—</span>
              <span>凭据引用 / 证书</span><span>—</span>
              <span>最近心跳</span><span>—</span>
              <span>主机指纹</span><span>—</span>
            </div>
            <div className="sub" style={{ marginTop: 10 }}>
              代理与凭据读面待接线：fleet 的 GetBinding/NodeHealth 仅在服务内，未暴露 HTTP 读接口，此处按「—」降级。
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-h"><span className="ct">初始化进度</span></div>
          <div className="card-b">
            {BOOTSTRAP_STEPS.map((s, i) => (
              <div key={s.key} className="flex-c" style={{ gap: 8, marginBottom: 6 }}>
                <span className="sub" style={{ width: 20 }}>{i + 1}</span>
                <span style={{ flex: 1 }}>{s.label}</span>
                <span className="tag ghost"><i className="dot" />—</span>
              </div>
            ))}
            <div className="sub" style={{ marginTop: 8 }}>初始化检查点由 BootstrapState 持久化，读面待接线后展示已完成/失败步骤。</div>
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
            ) : <C21Empty title="暂无任务" desc="该节点暂无接管/隔离/升级等运维任务。" />}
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