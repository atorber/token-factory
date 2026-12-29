import { useEffect, useState } from 'react';
import type { Role } from '../permissions';
import { navGroupsForRole, pageMetaOfPath, type PageId } from '../nav';
import { navigate, useLocation } from '../router';
import { BrandMark, NavIcon } from './icons';

const MINI_KEY = 'tf-v4:sidebar-mini:v1';

function readInitialMini(): boolean {
  try {
    return window.localStorage.getItem(MINI_KEY) === '1';
  } catch {
    return false;
  }
}

export interface SidebarProps {
  role: Role;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  mini?: boolean;
  onToggleMini?: () => void;
}

export function Sidebar({ role, mobileOpen, onCloseMobile, mini: controlledMini, onToggleMini }: SidebarProps) {
  const location = useLocation();
  const activeMeta = pageMetaOfPath(location.path);
  const activeId: PageId | null = activeMeta ? activeMeta.id : null;
  const activeGroupId = activeMeta ? activeMeta.groupId : 'overview';
  const groups = navGroupsForRole(role);
  const [openGroup, setOpenGroup] = useState<string>(activeGroupId);
  const [localMini, setLocalMini] = useState<boolean>(readInitialMini);
  const isMini = controlledMini ?? localMini;

  const toggleMini = () => {
    if (onToggleMini) {
      onToggleMini();
      return;
    }
    setLocalMini((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MINI_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    setOpenGroup(activeGroupId);
  }, [activeGroupId]);

  useEffect(() => {
    if (!groups.some((g) => g.id === openGroup)) {
      setOpenGroup(groups[0]?.id || 'overview');
    }
  }, [groups, openGroup]);

  const go = (path: string) => {
    navigate(path);
    onCloseMobile();
  };

  const handleGroupClick = (groupId: string, isOpen: boolean) => {
    if (isMini && !mobileOpen) {
      toggleMini();
      setOpenGroup(groupId);
      return;
    }
    setOpenGroup(isOpen ? '' : groupId);
  };

  return (
    <>
      {mobileOpen ? <div className="v4-sidebar-scrim" onClick={onCloseMobile} aria-hidden="true" /> : null}
      <aside
        className={`v4-sidebar ${isMini ? 'is-mini' : ''} ${mobileOpen ? 'is-open' : ''}`.trim()}
        data-testid="v4-sidebar"
      >
        <a
          href="/overview"
          className="v4-sidebar-brand"
          onClick={(e) => {
            e.preventDefault();
            go('/overview');
          }}
          title="Token 工厂"
        >
          <span className="v4-sidebar-logo">
            <BrandMark size={28} />
          </span>
          <div className="v4-sidebar-brand-text">
            <div className="v4-sidebar-title">Token 工厂</div>
            <div className="v4-sidebar-version">V4.0</div>
          </div>
        </a>

        <nav className="v4-nav" aria-label="主导航">
          {groups.map((group) => {
            const isDirect = Boolean(group.direct);
            const isOpen = isDirect || openGroup === group.id;
            const containsActive = group.items.some((it) => it.id === activeId);
            return (
              <div key={group.id} className="v4-nav-group" data-testid={`nav-group-${group.id}`}>
                {isDirect ? (
                  group.items.map((item) => (
                    <a
                      key={item.id}
                      href={item.path}
                      title={item.title}
                      className={`v4-nav-direct ${activeId === item.id ? 'is-active' : ''}`.trim()}
                      data-testid={`nav-item-${item.id}`}
                      onClick={(e) => {
                        e.preventDefault();
                        go(item.path);
                      }}
                    >
                      <NavIcon name={group.icon} size={18} />
                      <span className="v4-nav-direct-label">{item.title}</span>
                    </a>
                  ))
                ) : (
                  <>
                    <button
                      type="button"
                      title={group.label}
                      className={`v4-nav-group-head ${containsActive ? 'is-current' : ''}`.trim()}
                      aria-expanded={isOpen}
                      data-testid={`nav-group-toggle-${group.id}`}
                      onClick={() => handleGroupClick(group.id, isOpen)}
                    >
                      <NavIcon name={group.icon} size={18} />
                      <span className="v4-nav-group-label">{group.label}</span>
                      <span className="v4-nav-caret" aria-hidden="true">
                        <NavIcon name={isOpen ? 'down' : 'right'} size={14} />
                      </span>
                    </button>
                    {isOpen ? (
                      <div className="v4-nav-items">
                        {group.items.map((item) => (
                          <a
                            key={item.id}
                            href={item.path}
                            className={`v4-nav-item ${activeId === item.id ? 'is-active' : ''}`.trim()}
                            data-testid={`nav-item-${item.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              go(item.path);
                            }}
                          >
                            <span>{item.title}</span>
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            );
          })}
        </nav>

        <button
          type="button"
          className="v4-sidebar-fold"
          onClick={toggleMini}
          data-testid="sidebar-toggle"
          title={isMini ? '展开菜单' : '收起菜单'}
          aria-label={isMini ? '展开菜单' : '收起菜单'}
        >
          <NavIcon name={isMini ? 'unfold' : 'fold'} size={17} />
          <span>{isMini ? '展开菜单' : '收起菜单'}</span>
        </button>
      </aside>
    </>
  );
}
