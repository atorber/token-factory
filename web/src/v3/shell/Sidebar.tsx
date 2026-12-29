import React, { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import type { VisibleNavGroup } from '../permissions';

export function Sidebar({
  groups, currentBase, collapsed, onToggleCollapse, mobileOpen, onCloseMobile, onNavigate, onExpandSidebar,
}: {
  groups: VisibleNavGroup[];
  currentBase: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNavigate: (path: string) => void;
  onExpandSidebar: () => void;
}) {
  const currentGroup = groups.find((g) => g.items.some((it) => it.path === currentBase))?.id || groups[0]?.id || '';
  const [expanded, setExpanded] = useState<string>(currentGroup);
  useEffect(() => {
    setExpanded(currentGroup);
  }, [currentGroup]);

  const handleGroupClick = (g: VisibleNavGroup) => {
    if (collapsed) {
      onExpandSidebar();
      setExpanded(g.id);
      return;
    }
    setExpanded((prev) => (prev === g.id ? '' : g.id));
  };

  const go = (path: string) => {
    onNavigate(path);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen && <div className="v3-sidebar-backdrop" onClick={onCloseMobile} />}
      <aside className={`v3-sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`} data-testid="sidebar">
        <div className="v3-brand" onClick={() => go(groups[0]?.items[0]?.path || '/overview')} role="button" tabIndex={0}>
          <span className="v3-brand-logo"><Icon name="logo" size={24} /></span>
          {!collapsed && <span className="v3-brand-name">Token 工厂</span>}
        </div>

        <nav className="v3-nav" aria-label="主导航">
          {groups.map((g) => {
            const isActiveGroup = g.items.some((it) => it.path === currentBase);
            if (g.direct) {
              const it = g.items[0];
              return (
                <button
                  key={g.id}
                  className={`v3-nav-direct ${currentBase === it.path ? 'active' : ''}`}
                  data-testid={`nav-${it.path}`}
                  title={g.label}
                  onClick={() => go(it.path)}
                >
                  <span className="v3-nav-ic"><Icon name={g.icon} size={18} /></span>
                  {!collapsed && <span className="v3-nav-label">{g.label}</span>}
                </button>
              );
            }
            const open = expanded === g.id && !collapsed;
            return (
              <div key={g.id} className={`v3-nav-group ${isActiveGroup ? 'has-active' : ''}`}>
                <button
                  className={`v3-nav-direct v3-nav-group-head ${isActiveGroup ? 'active-parent' : ''}`}
                  data-testid={`nav-group-${g.id}`}
                  title={g.label}
                  aria-expanded={open}
                  onClick={() => handleGroupClick(g)}
                >
                  <span className="v3-nav-ic"><Icon name={g.icon} size={18} /></span>
                  {!collapsed && <span className="v3-nav-label">{g.label}</span>}
                  {!collapsed && (
                    <span className={`v3-nav-chev ${open ? 'open' : ''}`}>
                      <Icon name="chevronDown" size={15} />
                    </span>
                  )}
                </button>
                {open && (
                  <div className="v3-nav-children">
                    {g.items.map((it) => (
                      <button
                        key={it.path}
                        className={`v3-nav-item ${currentBase === it.path ? 'active' : ''}`}
                        data-testid={`nav-${it.path}`}
                        onClick={() => go(it.path)}
                      >
                        {it.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <button className="v3-sidebar-foot" onClick={onToggleCollapse} title={collapsed ? '展开侧边栏' : '收起侧边栏'} data-testid="sidebar-collapse">
          <Icon name={collapsed ? 'chevronRight' : 'chevron-left'} size={16} />
          {!collapsed && <span>收起侧边栏</span>}
        </button>
      </aside>
    </>
  );
}