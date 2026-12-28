// C 阶段共享 UI：状态/轴中文标签、页面头、空态/错误态、筛选抽屉（360px）、
// 数值右对齐与模拟环境常驻标识约定。
import React from 'react';

/* ==================== 状态标签（v21 状态轴 → 中文 + 色调） ==================== */

export type Tone = 'ok' | 'brand' | 'ghost' | 'err' | 'warn' | 'info';

const STATUS: Record<string, { tone: Tone; label: string }> = {
  // 集群
  planning: { tone: 'ghost', label: '规划中' },
  building: { tone: 'info', label: '建设中' },
  ready: { tone: 'ok', label: '就绪' },
  degraded: { tone: 'warn', label: '降级' },
  draining: { tone: 'warn', label: '排空中' },
  retired: { tone: 'ghost', label: '已注销' },
  // 资源组
  draft: { tone: 'ghost', label: '草稿' },
  available: { tone: 'ok', label: '可用' },
  frozen: { tone: 'info', label: '已冻结' },
  archived: { tone: 'ghost', label: '已归档' },
  // 成员（ClusterMember.state）
  not_joined: { tone: 'ghost', label: '未入群' },
  joining: { tone: 'info', label: '入群中' },
  joined: { tone: 'ok', label: '已入群' },
  leaving: { tone: 'warn', label: '退群中' },
  verify: { tone: 'warn', label: '待核对' },
  // 运维任务（Operation / ChildTask.status）
  queued: { tone: 'ghost', label: '排队中' },
  running: { tone: 'brand', label: '执行中' },
  succeeded: { tone: 'ok', label: '成功' },
  failed: { tone: 'err', label: '失败' },
  partial: { tone: 'warn', label: '部分完成' },
  reconcile: { tone: 'warn', label: '结果待核对' },
  cancelled: { tone: 'ghost', label: '已取消' },
  // 接管（AgentBinding.state）
  unmanaged: { tone: 'ghost', label: '未接管' },
  initializing: { tone: 'info', label: '初始化中' },
  pending_reg: { tone: 'warn', label: '待注册' },
  managed: { tone: 'ok', label: '已纳管' },
  revoked: { tone: 'ghost', label: '已注销' },
  // 健康
  unknown: { tone: 'ghost', label: '未知' },
  healthy: { tone: 'ok', label: '健康' },
  faulty: { tone: 'err', label: '故障' },
  recheck: { tone: 'warn', label: '复检' },
  // 分配（Placement.state）
  pending: { tone: 'ghost', label: '待占用' },
  occupied: { tone: 'brand', label: '已占用' },
  deploying: { tone: 'info', label: '部署中' },
  releasing: { tone: 'warn', label: '释放中' },
  released: { tone: 'ghost', label: '已释放' },
};

const CONTROL_TONE: Tone = 'info';
const WORKER_TONE: Tone = 'ghost';

/** 状态值 → {tone, label}；未知值原样回显（不上演内部话术）。 */
export function statusInfo(value: string | undefined | null): { tone: Tone; label: string } {
  if (!value) return { tone: 'ghost', label: '—' };
  return STATUS[value] || { tone: 'ghost', label: value };
}

/** 状态圆点标签（单色、无彩色 emoji）。 */
export function V21Tag({ status, label }: { status: string | undefined | null; label?: string }) {
  const info = statusInfo(status);
  return (
    <span className={`tag ${info.tone}`}>
      <i className="dot" />
      {label ?? info.label}
    </span>
  );
}

/** 成员角色标签。 */
export function RoleTag({ role }: { role: string | undefined }) {
  const isControl = role === 'control';
  return (
    <span className={`tag ${isControl ? CONTROL_TONE : WORKER_TONE}`}>
      <i className="dot" />
      {isControl ? '控制面' : role === 'worker' ? '工作节点' : (role || '—')}
    </span>
  );
}

/* ==================== 维度中文名 ==================== */

const PURPOSE: Record<string, string> = {
  inference: '推理', trial_rent: '试租', control_plane: '控制面', storage: '存储',
};
const ISOLATION: Record<string, string> = {
  tenant: '专属', exclusive: '专属部署', shared: '共享',
};

export const purposeLabel = (v?: string) => (v && PURPOSE[v]) || v || '—';
export const isolationLabel = (v?: string) => (v && ISOLATION[v]) || v || '—';

/* ==================== 运维任务来源中文名 ==================== */

const KIND: Record<string, string> = {
  takeover: '接管', bootstrap: '初始化', register: '注册', isolate: '隔离',
  upgrade: '升级', drain: '排空', join: '入群', leave: '退群', reinstall: '重装',
};

export const kindLabel = (kind?: string) => (kind && KIND[kind]) || kind || '—';

/* ==================== 时间 / 时长 / 数值 ==================== */

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export function fmtDur(from?: string | null, to?: string | null): string {
  if (!from || !to) return '—';
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return '—';
  const s = Math.max(0, Math.round((b - a) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/* ==================== 页面头 ==================== */

export function C21Head({ title, desc, actions }: { title: string; desc: string; actions?: React.ReactNode }) {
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

/* ==================== 空态 / 错误态 ==================== */

export function C21Empty({ title, desc, action }: { title: string; desc?: string; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="et">{title}</div>
      {desc && <div className="sub">{desc}</div>}
      {action && <div className="mt12">{action}</div>}
    </div>
  );
}

export function C21Error({ err, onRetry }: { err?: string | null; onRetry?: () => void }) {
  if (!err) return null;
  return (
    <div className="alert warn">
      <span className="ai">⚠️</span>
      <div>
        <div>{err}</div>
        {onRetry && <button type="button" className="link mt8" onClick={onRetry}>重试</button>}
      </div>
    </div>
  );
}

/* ==================== 模拟环境常驻标识 ==================== */

export const SIM_MARKER = '模拟环境';

export function SimNote() {
  return (
    <div className="sub" style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
      <span className="tag info"><i className="dot" />{SIM_MARKER}</span>
      <span>模拟底座演示数据，未接触真实机器或凭据；后端未接线时以空态降级展示。</span>
    </div>
  );
}

/* ==================== 筛选抽屉（360px） ==================== */

export function FilterDrawer({
  open, title, onClose, onReset, children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onReset?: () => void;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="drawer-mask" onClick={onClose} />
      <aside className="drawer" style={{ width: 360 }}>
        <div className="drawer-h">
          <span className="mt">{title}</span>
          <button type="button" className="mx" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="drawer-b">{children}</div>
        <div className="drawer-f">
          {onReset && <button type="button" className="btn" onClick={onReset}>重置</button>}
          <button type="button" className="btn pri" onClick={onClose}>完成</button>
        </div>
      </aside>
    </>
  );
}

/* ==================== 表格首列（对象名）/末列（操作）横滚吸附 ==================== */

export const stickyNameStyle: React.CSSProperties = {
  position: 'sticky', left: 0, background: 'var(--panel, #fff)', zIndex: 2,
  minWidth: 160, maxWidth: 260, boxShadow: 'inset -1px 0 0 var(--line2, #eef1f6)',
};

export const stickyActStyle: React.CSSProperties = {
  position: 'sticky', right: 0, background: 'var(--panel, #fff)', zIndex: 2,
  whiteSpace: 'nowrap', boxShadow: 'inset 1px 0 0 var(--line2, #eef1f6)',
};

/* ==================== 过滤组合搜索（对象名 + 状态） ==================== */

export function idx(v: string | undefined | null): string {
  return (v || '').toLowerCase();
}