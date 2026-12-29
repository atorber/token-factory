
import { useState, type ReactNode } from 'react';
import { Btn, EmptyState, Modal, PageHeader } from '../../components/ui';
import { getRole } from '../../mock/store';
import './domain.css';

export function Page({ id, title, description, actions, children }: { id: string; title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  return <div className="v4-page cm-page" data-testid={'page-' + id}>
    <PageHeader title={title} description={description} actions={actions} />
    {children}
  </div>;
}
export function Grid({ headers, rows, empty = '没有符合条件的记录' }: { headers: string[]; rows: ReactNode[][]; empty?: string }) {
  if (!rows.length) return <EmptyState title={empty} />;
  return <div className="cm-table-wrap"><table className="cm-table">
    <thead><tr>{headers.map((label) => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>{rows.map((cells, index) => <tr key={index}>{cells.map((cell, column) => <td key={column}>{cell ?? '—'}</td>)}</tr>)}</tbody>
  </table></div>;
}
export function Details({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="cm-details">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>;
}
export function Detail({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return <Modal open title={title} onClose={close} width={920} className="cm-dialog">{children}</Modal>;
}
type Option = string | { value: string; label: string; disabled?: boolean };
export const option = (value: string, label: string, disabled?: boolean): Option => ({ value, label, disabled });
function renderOption(value: Option) {
  const o = typeof value === 'string' ? { value, label: value } : value;
  return <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>;
}
export const distinct = (values: string[]) => [...new Set(values)];
export function Filter({ label, value, options, change }: { label: string; value: string; options: Option[]; change: (value: string) => void }) {
  return <label className="cm-filter">{label}<select value={value} onChange={(e) => change(e.target.value)}>
    <option value="">全部</option>{options.map(renderOption)}
  </select></label>;
}
export interface Input {
  name: string;
  label: string;
  value?: string | number;
  options?: Option[];
  multiple?: boolean;
  type?: string;
  required?: boolean;
  hint?: string;
}
export type Values = Record<string, string>;
interface FormSpec {
  title: string;
  fields?: Input[] | ((v: Values) => Input[]);
  defaults?: Values;
  onChange?: (next: Values, name: string) => Values;
  preview?: ReactNode | ((v: Values) => ReactNode);
  submit: (values: Values) => unknown;
  label?: string;
}
function ActionForm({ spec, close }: { spec: FormSpec; close: () => void }) {
  const [values, setValues] = useState<Values>(spec.defaults ?? {});
  const [error, setError] = useState('');
  const fields = typeof spec.fields === 'function' ? spec.fields(values) : spec.fields ?? [];
  const preview = typeof spec.preview === 'function' ? spec.preview(values) : spec.preview;
  return <Modal open title={spec.title} onClose={close} width={780} className="cm-dialog">
    <form onSubmit={(e) => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const parsed = Object.fromEntries(fields.map((f) => [f.name, data.getAll(f.name).join(f.multiple ? ',' : '')]));
      try { spec.submit(parsed); close(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    }}>
      {preview}
      <div className="cm-fields">{fields.map((f) => {
        const current = values[f.name] ?? String(f.value ?? '');
        const change = (value: string) => setValues((prev) => {
          const next = { ...prev, [f.name]: value };
          return spec.onChange?.(next, f.name) ?? next;
        });
        return <label key={f.name} className="cm-input">
          <span>{f.label}{f.required ? ' *' : ''}</span>
          {f.options ? <select name={f.name} multiple={f.multiple} required={f.required} value={f.multiple ? split(current) : current}
            onChange={(e) => change(Array.from(e.currentTarget.selectedOptions, (o) => o.value).join(','))}>
            {!f.multiple && <option value="">请选择</option>}{f.options.map(renderOption)}
          </select> : f.type === 'textarea' ? <textarea name={f.name} required={f.required} value={current} onChange={(e) => change(e.target.value)} /> :
            <input name={f.name} required={f.required} value={current} type={f.type ?? 'text'} step={f.type === 'number' ? 'any' : undefined}
              onChange={(e) => change(e.target.value)} />}
          {f.hint && <small>{f.hint}</small>}
        </label>;
      })}</div>
      {error && <p role="alert" className="cm-error">{error}</p>}
      <div className="cm-buttons"><Btn onClick={close}>取消</Btn><Btn type="submit" variant="primary">{spec.label || '确认'}</Btn></div>
    </form>
  </Modal>;
}
export function useActions() {
  const [spec, setSpec] = useState<FormSpec | null>(null);
  const writable = getRole() !== 'viewer';
  return {
    button: (label: string, form: Omit<FormSpec, 'title'> & { title?: string }, disabled = false, primary = false) =>
      writable && <Btn size="sm" variant={primary ? 'primary' : 'default'} disabled={disabled} onClick={() => setSpec({ ...form, title: form.title || label })}>{label}</Btn>,
    modal: spec && <ActionForm spec={spec} close={() => setSpec(null)} />,
  };
}
export function split(value?: string) {
  return value?.split(/[,，]/).map((part) => part.trim()).filter(Boolean) ?? [];
}
export function input(name: string, label: string, value?: string | number, required = true, type = 'text'): Input {
  return { name, label, value, required, type };
}
export function select(name: string, label: string, options: Option[], value?: string, required = true, multiple = false): Input {
  return { name, label, options, value, required, multiple };
}
export function time(value?: string) {
  return value?.replace('T', ' ').slice(0, 16) ?? '—';
}
export function beijing(value?: string) {
  return value ? value + '+08:00' : undefined;
}
