import { Component, useEffect, useState, type ReactNode } from 'react';
import { getRole, getScenario, useV4Store } from './mock/store';
import { navigate, resolveRoute, useLocation } from './router';
import { ROLE_LABEL } from './permissions';
import { Sidebar } from './shell/Sidebar';
import { Topbar } from './shell/Topbar';
import { CommandPalette } from './shell/CommandPalette';
import { PageHeader, Panel, EmptyState, Btn, StateNotice } from './components/ui';
import { PAGE_COMPONENTS } from './pages/registry';

interface BoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface BoundaryState {
  error: Error | null;
  lastKey: string;
}

class PageErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { error: null, lastKey: props.resetKey };
  }

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidUpdate(prevProps: BoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, lastKey: this.props.resetKey });
    }
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="v4-page" data-testid="page-error">
          <PageHeader title="页面渲染异常" subtitle="可恢复错误" description="当前页面发生异常，可返回生产总览继续操作。" />
          <Panel title="错误说明">
            <StateNotice
              kind="error"
              title="页面加载失败"
              description={this.state.error.message}
              action={
                <Btn
                  variant="primary"
                  data-testid="page-error-home"
                  onClick={() => {
                    this.setState({ error: null });
                    navigate('/overview');
                  }}
                >
                  返回生产总览
                </Btn>
              }
            />
          </Panel>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const state = useV4Store();
  const role = getRole();
  const scenario = getScenario();
  const location = useLocation();
  const route = resolveRoute(location, role);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    if (route.kind === 'redirect') navigate(route.to, { replace: true });
  }, [route]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.path]);

  let body: ReactNode = null;
  if (route.kind === 'page') {
    const Comp = PAGE_COMPONENTS[route.meta.id];
    body = Comp ? (
      <PageErrorBoundary resetKey={`${route.path}:${scenario}:${state.seq}`}>
        <Comp />
      </PageErrorBoundary>
    ) : (
      <div className="v4-page">
        <Panel title="页面未注册">
          <StateNotice kind="empty" title="该页面尚未注册" description="请联系平台管理员检查菜单配置。" />
        </Panel>
      </div>
    );
  } else if (route.kind === 'no_permission') {
    body = (
      <div className="v4-page" data-testid="page-no-permission">
        <PageHeader
          title="无权限访问"
          subtitle={route.meta.title}
          description="当前角色无权查看此页面，相关入口已在导航与搜索中隐藏。"
        />
        <Panel>
          <StateNotice
            kind="no-permission"
            title={`无权访问「${route.meta.title}」`}
            description={`当前角色为${ROLE_LABEL[role]}。操作日志对管理员开放全厂记录、对操作员开放本人记录；用户与权限仅对管理员开放。`}
            action={
              <Btn variant="primary" data-testid="no-permission-home" onClick={() => navigate('/overview')}>
                返回生产总览
              </Btn>
            }
          />
        </Panel>
      </div>
    );
  } else if (route.kind === 'not_found') {
    body = (
      <div className="v4-page" data-testid="page-not-found">
        <PageHeader title="页面不存在" description={`未找到路径 ${route.path}。`} />
        <Panel>
          <EmptyState
            title="未找到对应页面"
            description="可返回生产总览，或按 ⌘K 搜索功能与业务对象。"
            action={
              <Btn variant="primary" data-testid="not-found-home" onClick={() => navigate('/overview')}>
                返回生产总览
              </Btn>
            }
          />
        </Panel>
      </div>
    );
  }

  return (
    <div className="v4-app">
      <Sidebar role={role} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)} />
      <div className="v4-main">
        <Topbar
          state={state}
          role={role}
          scenario={scenario}
          onOpenSearch={() => setSearchOpen(true)}
          onToggleSidebar={() => setMobileOpen((v) => !v)}
        />
        <main className="v4-content" data-testid="v4-content">
          {body}
        </main>
      </div>
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} state={state} role={role} />
    </div>
  );
}
