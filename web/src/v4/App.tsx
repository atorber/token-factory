import { Component, useEffect, useState, type ReactNode } from 'react';
import { getRole, getScenario, useV4Store } from './mock/store';
import { navigate, resolveRoute, useLocation } from './router';
import { Sidebar } from './shell/Sidebar';
import { Topbar } from './shell/Topbar';
import { CommandPalette } from './shell/CommandPalette';
import { PageHeader, Panel, EmptyState, Btn } from './components/ui';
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
          <PageHeader title="页面渲染异常" subtitle="可恢复错误" description="页面组件抛出异常，已由 V4 壳层捕获；可返回生产总览继续操作。" />
          <Panel title="错误信息">
            <p>{this.state.error.message}</p>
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
        <Panel title="页面未注册">该页面尚未在 registry 中注册。</Panel>
      </div>
    );
  } else if (route.kind === 'no_permission') {
    body = (
      <div className="v4-page" data-testid="page-no-permission">
        <PageHeader
          title="无权限访问"
          subtitle={`${route.meta.code} ${route.meta.title}`}
          description="当前角色无权访问该页面。未授权入口已在导航与搜索中隐藏。"
        />
        <Panel title="权限说明">
          <p>
            当前角色为 <strong>{role === 'admin' ? '管理员' : role === 'operator' ? '操作员' : '查看者'}</strong>，没有查看「{route.meta.title}」的权限。
            （操作日志：管理员全厂、操作员仅本人、查看者不可见；用户与权限：仅管理员。）
          </p>
          <Btn variant="primary" data-testid="no-permission-home" onClick={() => navigate('/overview')}>
            返回生产总览
          </Btn>
        </Panel>
      </div>
    );
  } else if (route.kind === 'not_found') {
    body = (
      <div className="v4-page" data-testid="page-not-found">
        <PageHeader
          title="页面不存在"
          subtitle="V4.0"
          description={`未找到路径 ${route.path}。旧版页面不会自动跳转，请在 V4 内选择可用页面。`}
        />
        <EmptyState
          title="未找到该页面"
          description="该路径不属于 V4.0 的 31 个业务页面；可返回生产总览或使用 ⌘K 搜索。"
          action={
            <Btn variant="primary" data-testid="not-found-home" onClick={() => navigate('/overview')}>
              返回生产总览
            </Btn>
          }
        />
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