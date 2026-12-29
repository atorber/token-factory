/** 单色导航图标（内联 SVG，随 currentColor）。 */
export function NavIcon({ name, size = 18 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'overview':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case 'compute':
    case 'center':
    case 'pool':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="6" rx="2" />
          <rect x="4" y="14" width="16" height="6" rx="2" />
          <path d="M8 7h.01M8 17h.01" />
        </svg>
      );
    case 'model':
    case 'image':
    case 'recipe':
      return (
        <svg {...common}>
          <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
          <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
        </svg>
      );
    case 'production':
    case 'product':
    case 'line':
      return (
        <svg {...common}>
          <path d="M3 20V9l6 3V9l6 3V6l6 3v11H3z" />
          <path d="M7 20v-4h4v4" />
        </svg>
      );
    case 'scheduling':
    case 'gateway':
    case 'policy':
      return (
        <svg {...common}>
          <path d="M4 7h9M4 17h9M17 4v16" />
          <circle cx="15" cy="7" r="2" />
          <circle cx="15" cy="17" r="2" />
        </svg>
      );
    case 'monitoring':
    case 'monitor':
    case 'alert':
      return (
        <svg {...common}>
          <path d="M3 12h4l2-6 4 12 2-6h6" />
        </svg>
      );
    case 'analytics':
    case 'efficiency':
    case 'quality':
    case 'cost':
      return (
        <svg {...common}>
          <path d="M4 20V4M4 20h16" />
          <path d="M8 16v-5M12 16V8M16 16v-3M20 16V6" />
        </svg>
      );
    case 'system':
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1" />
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