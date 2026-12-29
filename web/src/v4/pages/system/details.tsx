import type { ReactNode } from 'react';
import './system.css';

export function Details({ fields }: { fields: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="v4-system-fields">
      {fields.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>
      ))}
    </dl>
  );
}

export function FormError({ message }: { message: string }) {
  return message ? <p className="v4-system-error" role="alert">{message}</p> : null;
}
