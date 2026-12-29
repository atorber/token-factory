/** 单色线性图标（内联 SVG，随 currentColor，视觉对齐 V4.0 overview 原型）。 */
export function NavIcon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    className,
  };
  switch (name) {
    case 'overview':
    case 'home':
      return (
        <svg {...common}>
          <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />
        </svg>
      );
    case 'compute':
    case 'center':
    case 'pool':
    case 'chip':
      return (
        <svg {...common}>
          <path d="M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
        </svg>
      );
    case 'model':
    case 'image':
    case 'recipe':
      return (
        <svg {...common}>
          <path d="M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5" />
        </svg>
      );
    case 'production':
    case 'product':
    case 'line':
    case 'factory':
      return (
        <svg {...common}>
          <path d="M3 21V9l6 4V9l6 4 1-10h4l1 18zM7 17h1m3 0h1m3 0h1" />
        </svg>
      );
    case 'scheduling':
    case 'gateway':
    case 'policy':
    case 'route':
      return (
        <svg {...common}>
          <path d="M3 7h17l-4-4m4 4-4 4M21 17H4l4 4m-4-4 4-4" />
        </svg>
      );
    case 'monitoring':
    case 'monitor':
    case 'alert':
      return (
        <svg {...common}>
          <path d="M3 4h18v14H3zM7 11h2l2-4 3 8 2-4h2M9 21h6" />
        </svg>
      );
    case 'analytics':
    case 'efficiency':
    case 'quality':
    case 'cost':
    case 'stats':
      return (
        <svg {...common}>
          <path d="M3 3v18h18M8 16v-5m5 5V5m5 11V8" />
        </svg>
      );
    case 'system':
    case 'settings':
      return (
        <svg {...common}>
          <path d="M12 2l9 5v10l-9 5-9-5V7zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0" />
        </svg>
      );
    case 'cluster':
    case 'group':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="18" cy="6" r="2.5" />
          <circle cx="12" cy="18" r="2.5" />
          <path d="M8 7.5l2.8 8M16 7.5l-2.8 8M8.5 6h7" />
        </svg>
      );
    case 'customer':
    case 'users':
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3" />
          <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
          <path d="M16 6.5a3 3 0 010 5.8M18 20c0-2.2-.8-4.1-2-5.4" />
        </svg>
      );
    case 'right':
      return (
        <svg {...common} width={size} height={size}>
          <path d="M9 6l6 6-6 6" />
        </svg>
      );
    case 'down':
      return (
        <svg {...common} width={size} height={size}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      );
    case 'fold':
      return (
        <svg {...common}>
          <path d="M3 4h18v16H3zM9 4v16m8-11-3 3 3 3" />
        </svg>
      );
    case 'unfold':
      return (
        <svg {...common}>
          <path d="M3 4h18v16H3zM9 4v16m5-11 3 3-3 3" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="M16 16l5 5" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...common}>
          <path d="M3 18h18l-2-4v-4a7 7 0 0 0-14 0v4zM10 21h4" />
        </svg>
      );
    case 'todo':
      return (
        <svg {...common}>
          <path d="M9 5H4v16h16V5h-5M9 3h6v4H9zM8 13l3 3 5-5" />
        </svg>
      );
    case 'menu':
      return (
        <svg {...common}>
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'bolt':
      return (
        <svg {...common}>
          <path d="M13 2L4 14h7l-1 8 9-12h-7z" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M5 12l5 5 9-10" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      );
    case 'alert-triangle':
      return (
        <svg {...common}>
          <path d="M12 3L2 20h20L12 3zM12 9v5M12 17h.01" />
        </svg>
      );
    case 'demand':
    case 'request':
    case 'ledger':
    case 'audit':
    case 'qa':
    default:
      return (
        <svg {...common}>
          <rect x="5" y="3" width="14" height="18" rx="2" />
          <path d="M9 8h6M9 12h6M9 16h4" />
        </svg>
      );
  }
}

export function BrandMark({ size = 28 }: { size?: number }) {
  const h = Math.round((size * 32) / 30);
  return (
    <svg width={size} height={h} viewBox="0 0 30 32" aria-hidden="true">
      <path fill="#2767ed" d="M1 8 15 0l14 8-14 8zM1 12l12 7v13L1 25z" />
      <path fill="#67a4ff" d="M29 12 17 19v13l12-7z" />
    </svg>
  );
}
