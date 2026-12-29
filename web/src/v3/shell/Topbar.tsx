import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import type { Identity, V3State } from '../mock/types';
import { IDENTITY_META } from '../permissions';

export function Topbar({
  state, identity, onSwitchIdentity, onOpenDemo, onOpenSearch, onMenu, onNavigate,
}: {
  state: V3State;
  identity: Identity;
  onSwitchIdentity: (next: Identity) => void;
  onOpenDemo: () => void;
  onOpenSearch: () => void;
  onMenu: () => void;
  onNavigate: (path: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, []);
  const meta = IDENTITY_META[identity];
  const factoryName = state.factory?.name || '未建厂';
  const pendingAlerts = identity === 'operator'
    ? state.alerts.filter((a) => a.status !== 'closed' && !a.recoveredAt).length
    : 0;

  return (
    <header className="v3-topbar">
      <button className="v3-icon-btn v3-menu-btn" onClick={onMenu} aria-label="打开菜单" data-testid="mobile-menu">
        <Icon name="menu" size={20} />
      </button>
      <button className="v3-factory-pill" onClick={() => onNavigate('/system/factory')} title="工厂设置">
        <span className="v3-factory-name">{factoryName}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      <span className="v3-sim-badge" data-testid="sim-badge">模拟数据</span>
      <div className="v3-topbar-spacer" />
      <button className="v3-search-btn" onClick={onOpenSearch} data-testid="open-search">
        <Icon name="search" size={16} />
        <span className="v3-search-text">搜索</span>
        <kbd className="v3-kbd">⌘K</kbd>
      </button>
      <button
        className="v3-icon-btn v3-bell"
        title={identity === 'operator' ? `告警中心（未处理 ${pendingAlerts}）` : '告警中心'}
        onClick={() => onNavigate('/system/alerts')}
        data-testid="notification-btn"
      >
        <Icon name="bell" size={19} />
        {pendingAlerts > 0 && <span className="v3-bell-dot" data-testid="notification-count">{pendingAlerts}</span>}
      </button>
      <button className="v3-btn ghost sm v3-demo-btn" onClick={onOpenDemo} data-testid="demo-control-btn">
        <Icon name="settings" size={15} />
        <span className="v3-demo-btn-text">演示控制</span>
      </button>
      <div className="v3-identity" ref={ref}>
        <button
          className="v3-identity-btn"
          onClick={() => setMenuOpen((v) => !v)}
          data-testid="identity-switch"
          aria-expanded={menuOpen}
        >
          <span className="v3-avatar"><Icon name="user" size={16} /></span>
          <span className="v3-identity-name">{identity === 'operator' ? '综合操作员' : '部门负责人（客服部）'}</span>
          <Icon name="chevronDown" size={14} />
        </button>
        {menuOpen && (
          <div className="v3-dropdown" role="menu" data-testid="identity-menu">
            <div className="v3-dropdown-title">切换演示身份</div>
            {(Object.keys(IDENTITY_META) as Identity[]).map((key) => {
              const m = IDENTITY_META[key];
              const active = key === identity;
              return (
                <button
                  key={key}
                  className={`v3-dropdown-item ${active ? 'active' : ''}`}
                  role="menuitemradio"
                  aria-checked={active}
                  data-testid={`identity-${key}`}
                  onClick={() => { setMenuOpen(false); onSwitchIdentity(key); }}
                >
                  <span className="v3-avatar sm"><Icon name="user" size={14} /></span>
                  <span className="v3-dropdown-item-text">
                    <strong>{key === 'operator' ? '综合操作员' : '部门负责人（客服部）'}</strong>
                    <small>{m.name} · {m.roleLabel}</small>
                  </span>
                  {active && <Icon name="check" size={15} />}
                </button>
              );
            })}
            <div className="v3-dropdown-foot">切换身份会清空选中对象、弹窗与搜索状态，并回到该身份默认页面。</div>
          </div>
        )}
      </div>
    </header>
  );
}