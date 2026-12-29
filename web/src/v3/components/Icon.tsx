import React from 'react';
import { Icon as BaseIcon } from '../../components/Icon';

const EXTRA: Record<string, React.ReactNode> = {
  play: <><path d="M7 4.5v15l12-7.5z" /></>,
  pause: <><path d="M8 5v14M16 5v14" /></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  'alert-triangle': <><path d="M12 3 2.5 20h19z" /><path d="M12 9v5" /><path d="M12 17h.01" /></>,
  power: <><path d="M12 3v9" /><path d="M6.3 6.6a8 8 0 1 0 11.4 0" /></>,
  'chevron-left': <><path d="m15 5-7 7 7 7" /></>,
  more: <><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>,
  filter: <><path d="M3 5h18l-7 8v6l-4-2v-4z" /></>,
  download: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 20h16" /></>,
  edit: <><path d="M4 20h4l11-11-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>,
  trash: <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  unlock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.5-2" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7h.01" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  'arrow-right': <><path d="M4 12h16" /><path d="m14 6 6 6-6 6" /></>,
  rocket: <><path d="M5 15c-1 3 0 5 4 4l11-11c-1-4-4-5-7-2z" /><path d="M9 15 5 19" /><circle cx="14" cy="10" r="1.5" /></>,
  gpu: <><rect x="5" y="7" width="14" height="10" rx="2" /><path d="M9 10v4M12 10v4M15 10v4" /><path d="M3 12h2M19 12h2" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.5" /></>,
  send: <><path d="m3 11 18-8-7 18-3-7z" /><path d="m11 14 10-11" /></>,
};

export function Icon({ name, size = 18, className = '', strokeWidth = 1.7 }: { name: string; size?: number; className?: string; strokeWidth?: number }) {
  const node = EXTRA[name];
  if (!node) return <BaseIcon name={name} size={size} className={className} strokeWidth={strokeWidth} />;
  return (
    <svg
      className={`icon v3-icon ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {node}
    </svg>
  );
}