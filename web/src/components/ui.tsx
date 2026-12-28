import React, { useEffect } from 'react';

export function StatusTag({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    healthy: ['ok', '运行中'],
    running: ['brand', '运行中'],
    busy: ['brand', '占用'],
    idle: ['ghost', '空闲'],
    isolated: ['err', '已隔离'],
    error: ['err', '异常'],
    warn: ['warn', '告警'],
    degraded: ['warn', '降级'],
    deploying: ['info', '部署中'],
    stopped: ['ghost', '已停止'],
    offline: ['ghost', '已下线'],
    success: ['ok', '成功'],
    failed: ['err', '失败'],
    timeout: ['warn', '超时'],
    done: ['ok', '已完成'],
    queued: ['ghost', '排队中'],
    cancelled: ['ghost', '已取消'],
    on: ['ok', '已上架'],
    off: ['ghost', '已停售'],
    active: ['ok', '生效中'],
    pending: ['warn', '待处理'],
    expired: ['ghost', '已过期'],
    rejected: ['err', '已驳回'],
    paid: ['ok', '已支付'],
    unpaid: ['warn', '待支付'],
    issued: ['ok', '已开具'],
    pass: ['ok', '通过'],
    review: ['warn', '待审批'],
    deployed: ['ok', '已部署'],
    verified: ['info', '已验证'],
    draft: ['ghost', '草稿'],
    open: ['err', '未处理'],
    ack: ['ghost', '已确认'],
    ok: ['ok', '正常'],
    ghost: ['ghost', '待配置'],
  };
  const [cls, label] = map[status] || ['', status];
  return (
    <span className={`tag ${cls}`}>
      <i className="dot" />
      {label}
    </span>
  );
}

export function Card({
  title,
  desc,
  actions,
  noPad,
  className = '',
  children,
}: {
  title?: string;
  desc?: string;
  actions?: React.ReactNode;
  noPad?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`card ${className}`}>
      {(title || desc || actions) && (
        <div className="card-h">
          {title && <span className="ct">{title}</span>}
          {desc && <span className="cd">{desc}</span>}
          {actions && <div className="ca">{actions}</div>}
        </div>
      )}
      <div className={`card-b ${noPad ? 'np' : ''}`}>{children}</div>
    </div>
  );
}

export function KpiCard({
  label,
  value,
  unit,
  extra,
  spark,
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  extra?: React.ReactNode;
  spark?: React.ReactNode;
}) {
  return (
    <div className="kpi">
      <div className="kl">{label}</div>
      <div className="kv">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {extra && <div className="kx">{extra}</div>}
      {spark}
    </div>
  );
}

export function AlertBar({ type = 'info', children }: { type?: 'info' | 'warn' | 'ok' | 'err'; children: React.ReactNode }) {
  const icons = { info: 'ℹ️', warn: '⚠️', ok: '✅', err: '⛔' };
  return (
    <div className={`alert ${type}`}>
      <span className="ai">{icons[type]}</span>
      <div>{children}</div>
    </div>
  );
}

export function Modal({
  open,
  title,
  size = '',
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  size?: '' | 'sm' | 'lg' | 'xl';
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className={`modal ${size}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-h">
          <span className="mt">{title}</span>
          <button className="mx" onClick={onClose}>✕</button>
        </div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  title,
  sub,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  sub?: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="drawer-mask" onClick={onClose} />
      <aside className="drawer">
        <div className="drawer-h">
          <span className="mt">{title}</span>
          {sub && <span className="sub">{sub}</span>}
          <button className="mx" onClick={onClose}>✕</button>
        </div>
        <div className="drawer-b">{children}</div>
        {footer && <div className="drawer-f">{footer}</div>}
      </aside>
    </>
  );
}

export function Field({
  label,
  req,
  hint,
  children,
}: {
  label: string;
  req?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className={`lb ${req ? 'req' : ''}`}>{label}</div>
      <div>
        {children}
        {hint && <div className="hint">{hint}</div>}
      </div>
    </>
  );
}

export function ProgressBar({ value, cls }: { value: number; cls?: '' | 'ok' | 'warn' | 'err' }) {
  const clamped = Math.min(1, Math.max(0, value));
  const color = cls ?? (clamped > 0.9 ? 'err' : clamped > 0.75 ? 'warn' : 'ok');
  return (
    <div className="pbar">
      <div className={`bar ${color}`}>
        <i style={{ width: `${(clamped * 100).toFixed(1)}%` }} />
      </div>
      <span>{(clamped * 100).toFixed(1)}%</span>
    </div>
  );
}

export function HBarList({
  items,
}: {
  items: Array<{ k: string; v: number; label?: string; cls?: string; color?: string }>;
}) {
  const max = Math.max(1, ...items.map((i) => i.v));
  return (
    <div>
      {items.map((i) => (
        <div key={i.k} style={{ marginBottom: 11 }}>
          <div className="flex-c" style={{ marginBottom: 5 }}>
            <span style={{ fontSize: 13 }} className="f1">{i.k}</span>
            <span style={{ fontSize: 12.5, color: 'var(--t2)', fontVariantNumeric: 'tabular-nums' }}>
              {i.label ?? i.v}
            </span>
          </div>
          <div className={`bar ${i.cls || ''}`}>
            <i style={{ width: `${(i.v / max * 100).toFixed(1)}%`, ...(i.color ? { background: i.color } : {}) }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function copyToClipboard(text: string, notify: (m: string, t?: 'ok' | 'err' | 'warn') => void) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(
      () => notify('已复制到剪贴板', 'ok'),
      () => notify('复制失败', 'err')
    );
  }
}

export function Pagination({
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
  sizeOptions = [10, 20, 50],
}: {
  total: number;
  page: number;
  pageSize: number;
  onPage: (p: number) => void;
  onPageSize: (s: number) => void;
  sizeOptions?: number[];
}) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const cur = Math.min(Math.max(1, page), totalPages);
  const nums: number[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) nums.push(i);
  } else {
    const start = Math.max(1, cur - 2);
    const end = Math.min(totalPages, start + 4);
    for (let i = start; i <= end; i++) nums.push(i);
  }
  return (
    <div className="pager">
      <span className="pg-total">共 {total} 条</span>
      <select className="pg-size" value={pageSize} onChange={e => { onPageSize(Number(e.target.value)); onPage(1); }} aria-label="每页条数">
        {sizeOptions.map(n => <option key={n} value={n}>{n} 条/页</option>)}
      </select>
      <div className="pg-nav">
        <button type="button" className="pg-btn" disabled={cur <= 1} onClick={() => onPage(cur - 1)} aria-label="上一页">‹</button>
        {nums.map(n => (
          <button key={n} type="button" className={`pg-num ${n === cur ? 'on' : ''}`} onClick={() => onPage(n)} aria-current={n === cur ? 'page' : undefined}>{n}</button>
        ))}
        <button type="button" className="pg-btn" disabled={cur >= totalPages} onClick={() => onPage(cur + 1)} aria-label="下一页">›</button>
      </div>
    </div>
  );
}
