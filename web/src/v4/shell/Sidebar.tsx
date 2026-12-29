import { useEffect, useState } from 'react';
import type { Role } from '../permissions';
import { navGroupsForRole, pageMetaOfPath, type PageId } from '../nav';
import { navigate, useLocation } from '../router';
import { NavIcon } from './icons';

export interface SidebarProps {
  role: Role;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ role, mobileOpen, onCloseMobile }: SidebarProps) {
  const location = useLocation();
  const activeMeta = pageMetaOfPath(location.path);
  const activeId: PageId | null = activeMeta ? activeMeta.id : null;
  const activeGroupId = activeMeta ? activeMeta.groupId : 'overview';
  const groups = navGroupsForRole(role);
  const [openGroup, setOpenGroup] = useState<string>(activeGroupId);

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

  return (
    <>
      {mobileOpen ? <div className="v4-sidebar-scrim" onClick={onCloseMobile} aria-hidden="true" /> : null}
      <aside className={`v4-sidebar ${mobileOpen ? 'is-open' : ''}`.trim()} data-testid="v4-sidebar">
        <div className="v4-sidebar-brand">
          <span className="v4-sidebar-logo" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path d="M12 2l9 5-9 5-9-5 9-5z" fill="var(--v4-blue)" />
              <path d="M3 12l9 5 9-5" stroke="var(--v4-blue)" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
          <div className="v4-sidebar-brand-text">
            <div className="v4-sidebar-title">Token 工厂</div>
            <div className="v4-sidebar-version">V4.0 演示</div>
          </div>
        </div>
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
                      className={`v4-nav-direct ${activeId === item.id ? 'is-active' : ''}`.trim()}
                      data-testid={`nav-item-${item.id}`}
                      onClick={(e) => {
                        e.preventDefault();
                        go(item.path);
                      }}
                    >
                      <NavIcon name={group.icon} />
                      <span>{item.title}</span>
                    </a>
                  ))
                ) : (
                  <>
                    <button
                      type="button"
                      className={`v4-nav-group-head ${containsActive ? 'is-current' : ''}`.trim()}
                      aria-expanded={isOpen}
                      data-testid={`nav-group-toggle-${group.id}`}
                      onClick={() => setOpenGroup(isOpen ? '' : group.id)}
                    >
                      <NavIcon name={group.icon} />
                      <span className="v4-nav-group-label">{group.label}</span>
                      <span className={`v4-nav-caret ${isOpen ? 'is-open' : ''}`.trim()} aria-hidden="true">
                        ▾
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
                            <span className="v4-nav-item-title">{item.title}</span>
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
        <div className="v4-sidebar-foot">
          <div className="v4-sidebar-foot-line">数据来自隔离 Mock 引擎</div>
          <div className="v4-sidebar-foot-line">当前角色：{role === 'admin' ? '管理员' : role === 'operator' ? '操作员' : '查看者'}</div>
        </div>
      </aside>
    </>
  );
}