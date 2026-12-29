/**
 * V4 共享 UI 组件（保留基线全部导出名与 props 兼容，并扩展 ProgressBar / StateNotice / Drawer / ConfirmDialog / DataTable）。
 * 基线导出：PageHeader / Panel / Btn / Tabs / Badge / StatusBadge / Metric / Modal / EmptyState / Field
 */
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { statusTone } from '../format';

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, subtitle, actions, children, className = '' }: PageHeaderProps) {
  return (
    <header className={`v4-page-header ${className}`.trim()}>
      <div className="v4-page-header-main">
        <div className="v4-page-header-titles">
          <div className="v4-page-title-line">
            <h1 className="v4-page-title">{title}</h1>
            {subtitle ? <div className="v4-page-subtitle">{subtitle}</div> : null}
          </div>
          {description ? <p className="v4-page-desc">{description}</p> : null}
        </div>
        {actions ? <div className="v4-page-actions">{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}

export interface PanelProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  padded?: boolean;
  id?: string;
}

export function Panel({ title, description, actions, children, footer, className = '', padded = true, id }: PanelProps) {
  return (
    <section id={id} className={`v4-panel ${className}`.trim()}>
      {title || actions || description ? (
        <div className="v4-panel-head">
          <div className="v4-panel-head-text">
            {title ? <h2 className="v4-panel-title">{title}</h2> : null}
            {description ? <p className="v4-panel-desc">{description}</p> : null}
          </div>
          {actions ? <div className="v4-panel-actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className={padded ? 'v4-panel-body' : 'v4-panel-body v4-panel-body-flush'}>{children}</div>
      {footer ? <div className="v4-panel-foot">{footer}</div> : null}
    </section>
  );
}

export type BtnVariant = 'primary' | 'default' | 'ghost' | 'danger' | 'subtle';

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
}

export function Btn({ variant = 'default', size = 'md', loading = false, className = '', children, disabled, type = 'button', ...rest }: BtnProps) {
  return (
    <button
      type={type}
      className={`v4-btn v4-btn-${variant} v4-btn-${size} ${className}`.trim()}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface TabsItem {
  key: string;
  label: ReactNode;
  count?: number | string;
  testId?: string;
}

export interface TabsProps {
  items: TabsItem[];
  value: string;
  onChange: (key: string) => void;
  className?: string;
  variant?: 'underline' | 'segmented';
}

export function Tabs({ items, value, onChange, className = '', variant = 'underline' }: TabsProps) {
  const cls = variant === 'segmented' ? 'v4-seg-tabs' : 'v4-tabs';
  const itemCls = variant === 'segmented' ? 'v4-seg-tab' : 'v4-tab';
  return (
    <div className={`${cls} ${className}`.trim()} role="tablist">
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          role="tab"
          aria-selected={value === it.key}
          data-testid={it.testId}
          className={`${itemCls} ${value === it.key ? 'is-active' : ''}`.trim()}
          onClick={() => onChange(it.key)}
        >
          <span>{it.label}</span>
          {it.count !== undefined ? <span className="v4-tab-count">{it.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'gray';

export interface BadgeProps {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
  dot?: boolean;
}

export function Badge({ children, tone = 'neutral', className = '', dot = false }: BadgeProps) {
  return (
    <span className={`v4-badge v4-badge-${tone} ${className}`.trim()}>
      {dot ? <span className="v4-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  status: string;
  label?: ReactNode;
  tone?: BadgeTone;
  className?: string;
  dot?: boolean;
}

export function StatusBadge({ status, label, tone, className = '', dot = true }: StatusBadgeProps) {
  return (
    <Badge tone={tone || statusTone(status)} className={className} dot={dot}>
      {label ?? status}
    </Badge>
  );
}

export interface MetricProps {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  sub?: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'blue' | 'green' | 'amber' | 'red';
  onClick?: () => void;
  icon?: ReactNode;
  className?: string;
  testId?: string;
}

export function Metric({ label, value, unit, sub, hint, tone = 'default', onClick, icon, className = '', testId }: MetricProps) {
  const clickable = typeof onClick === 'function';
  const content = (
    <>
      <div className="v4-metric-label">
        {icon ? <span className="v4-metric-icon">{icon}</span> : null}
        {label}
      </div>
      <div className="v4-metric-value-row">
        <span className={`v4-metric-value v4-metric-tone-${tone}`}>{value}</span>
        {unit ? <span className="v4-metric-unit">{unit}</span> : null}
      </div>
      {sub ? <div className="v4-metric-sub">{sub}</div> : null}
      {hint ? <div className="v4-metric-hint">{hint}</div> : null}
    </>
  );
  if (clickable) {
    return (
      <button type="button" className={`v4-metric v4-metric-clickable ${className}`.trim()} onClick={onClick} data-testid={testId}>
        {content}
      </button>
    );
  }
  return (
    <div className={`v4-metric ${className}`.trim()} data-testid={testId}>
      {content}
    </div>
  );
}

export interface ModalProps {
  open: boolean;
  title?: ReactNode;
  onClose?: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  testId?: string;
  className?: string;
}

export function Modal({ open, title, onClose, children, footer, width = 520, testId, className = '' }: ModalProps) {
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="v4-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`v4-modal ${className}`.trim()} role="dialog" aria-modal="true" style={{ maxWidth: width }} data-testid={testId}>
        <div className="v4-modal-head">
          <div className="v4-modal-title">{title}</div>
          {onClose ? (
            <button type="button" className="v4-modal-close" onClick={onClose} aria-label="关闭">
              ×
            </button>
          ) : null}
        </div>
        <div className="v4-modal-body">{children}</div>
        {footer ? <div className="v4-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

export function EmptyState({ title, description, action, icon, className = '' }: EmptyStateProps) {
  return (
    <div className={`v4-empty ${className}`.trim()}>
      {icon ? <div className="v4-empty-icon">{icon}</div> : null}
      <div className="v4-empty-title">{title}</div>
      {description ? <div className="v4-empty-desc">{description}</div> : null}
      {action ? <div className="v4-empty-action">{action}</div> : null}
    </div>
  );
}

export interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
}

export function Field({ label, hint, error, required, htmlFor, children, className = '' }: FieldProps) {
  return (
    <div className={`v4-field ${className}`.trim()}>
      {label ? (
        <label className="v4-field-label" htmlFor={htmlFor}>
          {label}
          {required ? <span className="v4-field-required"> *</span> : null}
        </label>
      ) : null}
      <div className="v4-field-control">{children}</div>
      {error ? <div className="v4-field-error">{error}</div> : hint ? <div className="v4-field-hint">{hint}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 扩展组件：ProgressBar / StateNotice / Drawer / ConfirmDialog / Table */
/* ------------------------------------------------------------------ */

export interface ProgressBarProps {
  value: number | null | undefined;
  color?: string;
  height?: number;
  className?: string;
  label?: string;
}

export function ProgressBar({ value, color = '#4e8bfa', height = 5, className = '', label }: ProgressBarProps) {
  const pct = value == null || !Number.isFinite(value) ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div
      className={`v4-bar ${className}`.trim()}
      style={{ height }}
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <i style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export type StateNoticeKind = 'empty' | 'no-permission' | 'missing' | 'error';

export interface StateNoticeProps {
  kind: StateNoticeKind;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  testId?: string;
  compact?: boolean;
}

export function StateNotice({ kind, title, description, action, testId, compact = false }: StateNoticeProps) {
  const tone = kind === 'error' ? 'red' : kind === 'no-permission' ? 'amber' : 'gray';
  const tag = kind === 'empty' ? '无记录' : kind === 'no-permission' ? '无权限' : kind === 'missing' ? '缺测' : '异常';
  return (
    <div className={`v4-state-notice ${compact ? 'is-compact' : ''} is-${kind}`.trim()} data-testid={testId}>
      <Badge tone={tone}>{tag}</Badge>
      <div className="v4-state-notice-body">
        <div className="v4-state-notice-title">{title}</div>
        {description ? <div className="v4-state-notice-desc">{description}</div> : null}
      </div>
      {action ? <div className="v4-state-notice-action">{action}</div> : null}
    </div>
  );
}

export interface DrawerProps {
  open: boolean;
  title?: ReactNode;
  onClose?: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  testId?: string;
}

export function Drawer({ open, title, onClose, children, footer, width = 480, testId }: DrawerProps) {
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="v4-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <aside className="v4-drawer" role="dialog" aria-modal="true" style={{ maxWidth: width }} data-testid={testId}>
        <div className="v4-drawer-head">
          <div className="v4-modal-title">{title}</div>
          {onClose ? (
            <button type="button" className="v4-modal-close" onClick={onClose} aria-label="关闭">
              ×
            </button>
          ) : null}
        </div>
        <div className="v4-drawer-body">{children}</div>
        {footer ? <div className="v4-drawer-foot">{footer}</div> : null}
      </aside>
    </div>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
  confirmTestId?: string;
  cancelTestId?: string;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel,
  testId,
  confirmTestId,
  cancelTestId,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      testId={testId}
      width={460}
      footer={
        <>
          <Btn data-testid={cancelTestId} onClick={onCancel}>
            {cancelLabel}
          </Btn>
          <Btn variant={danger ? 'danger' : 'primary'} data-testid={confirmTestId} onClick={onConfirm}>
            {confirmLabel}
          </Btn>
        </>
      }
    >
      {description ? <div className="v4-confirm-desc">{description}</div> : null}
    </Modal>
  );
}

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string | number;
  render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  className?: string;
  testId?: string;
}

export function DataTable<T>({ columns, rows, rowKey, onRowClick, empty, className = '', testId }: DataTableProps<T>) {
  if (rows.length === 0 && empty) {
    return <div data-testid={testId}>{empty}</div>;
  }
  return (
    <div className={`v4-table-scroll ${className}`.trim()} data-testid={testId}>
      <table className="v4-compact-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} style={{ textAlign: c.align || 'left', width: c.width }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? 'is-clickable' : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} style={{ textAlign: c.align || 'left' }}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
