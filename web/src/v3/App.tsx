import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from './contract';
import type { Identity } from './mock/types';
import { useV3Store, consumePersistWarning, guideVisit } from './mock/store';
import { resolveRoute } from './router';
import { defaultLandingPath, visibleNav, IDENTITY_META, scopeHint, APP_OWNER_ALLOWED_PATHS } from './permissions';
import { PAGE_BY_PATH } from './nav';
import { Sidebar } from './shell/Sidebar';
import { Topbar } from './shell/Topbar';
import { SearchModal } from './shell/SearchModal';
import { DemoDrawer } from './shell/DemoDrawer';
import { ToastHost, PageHeader, Tag, type ToastItem, type ToastTone } from './shell/ui';
import { Icon } from './components/Icon';

import { pages as overviewPages } from './pages/overview';
import { pages as computePages } from './pages/compute';
import { pages as modelsPages } from './pages/models';
import { pages as productionPages } from './pages/production';
import { pages as servicesPages } from './pages/services';
import { pages as analyticsPages } from './pages/analytics';
import { pages as systemPages } from './pages/system';

const PAGE_COMPONENTS: Record<string, React.ComponentType<PageProps>> = {
  ...overviewPages,
  ...computePages,
  ...modelsPages,
  ...productionPages,
  ...servicesPages,
  ...analyticsPages,
  ...systemPages,
};

interface Loc { pathname: string; search: string; }

function readLoc(): Loc {
  return { pathname: window.location.pathname, search: window.location.search };
}

function NoPermissionPage({ identity, forbiddenPath, pageLabel, onNavigate }: { identity: Identity; forbiddenPath: string; pageLabel?: string; onNavigate: (path: string) => void }) {
  const store = useV3Store();
  const { state } = store;
  const landing = defaultLandingPath(identity);
  const allowed = identity === 'operator' ? [] : APP_OWNER_ALLOWED_PATHS.map((p) => ({ path: p, label: PAGE_BY_PATH[p]?.label || p }));
  return (
    <div className="v3-page" data-testid="page-no-permission">
      <PageHeader title="无权限访问" subtitle={<span>当前身份：{IDENTITY_META[identity].roleLabel}</span>} actions={<Tag tone="warn">无权限</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <div className="v3-forbidden">
            <div className="v3-forbidden-ic"><Icon name="shield" size={28} /></div>
            <h2>当前身份无权访问{pageLabel ? `「${pageLabel}」` : '该页面'}</h2>
            <p className="v3-muted">请求路径：<code>{forbiddenPath}</code></p>
            <div className="v3-alert warn">
              <Icon name="info" size={16} />
              <div>{scopeHint(identity, state)}</div>
            </div>
            {allowed.length > 0 && (
              <div className="v3-forbidden-scope">
                <div className="v3-forbidden-scope-title">你的授权范围（可访问页面）：</div>
                <div className="v3-btn-row">
                  {allowed.map((a) => (
                    <button key={a.path} className="v3-btn ghost sm" onClick={() => onNavigate(a.path)} data-testid={`allowed-${a.path}`}>
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="v3-btn-row">
              <button className="v3-btn primary" onClick={() => onNavigate(landing)} data-testid="go-default-landing">
                前往默认页面（{PAGE_BY_PATH[landing]?.label || landing}）
              </button>
              <button className="v3-btn ghost" onClick={() => onNavigate(identity === 'operator' ? '/overview' : '/services/apps')}>
                返回首页
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function NotFoundPage({ path, identity, onNavigate }: { path: string; identity: Identity; onNavigate: (path: string) => void }) {
  const landing = defaultLandingPath(identity);
  return (
    <div className="v3-page" data-testid="page-404">
      <PageHeader title="页面不存在" subtitle="404 · 未匹配到 V3.0 路由" actions={<Tag tone="warn">404</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <div className="v3-forbidden">
            <div className="v3-forbidden-ic"><Icon name="help" size={28} /></div>
            <h2>未找到路径 <code>{path}</code></h2>
            <p className="v3-muted">该路径不是 V3.0 的 21 个业务页面，也没有对应的旧入口映射。已退出 MVP 的销售、交易、财务结算及批量入口不会跳回旧版 V2 应用或登录页。</p>
            <div className="v3-btn-row">
              <button className="v3-btn primary" onClick={() => onNavigate(landing)} data-testid="go-default-landing">
                返回默认页面（{PAGE_BY_PATH[landing]?.label || landing}）
              </button>
              <button className="v3-btn ghost" onClick={() => onNavigate('/overview')}>生产总览</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const store = useV3Store();
  const { state, identity, identityEpoch } = store;
  const [loc, setLoc] = useState<Loc>(readLoc);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  const lastNoticeRef = useRef('');
  const lastGuidePathRef = useRef('');

  const notify = useCallback((msg: string, tone: ToastTone = '') => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, msg, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, tone === 'err' ? 5600 : 3800);
  }, []);

  const navigate = useCallback((path: string, opts?: { replace?: boolean }) => {
    try {
      const url = new URL(path, window.location.origin);
      const nextSearch = url.search || '';
      const nextPath = url.pathname || '/';
      if (opts?.replace) window.history.replaceState(null, '', nextPath + nextSearch + url.hash);
      else window.history.pushState(null, '', nextPath + nextSearch + url.hash);
      setLoc({ pathname: nextPath, search: nextSearch });
    } catch {
      notify(`无法导航到 ${path}`, 'err');
    }
  }, [notify]);

  useEffect(() => {
    const onPop = () => setLoc(readLoc());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const w = consumePersistWarning();
    if (w) notify(w, 'warn');
    // 首次进入消费一次本地存储告警
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const resolved = useMemo(
    () => resolveRoute(state, identity, loc.pathname, loc.search),
    [state, identity, loc.pathname, loc.search],
  );

  // 规范路径重定向（replace）+ 提示
  useEffect(() => {
    if (resolved.redirectTo) {
      try {
        const url = new URL(resolved.redirectTo, window.location.origin);
        const target = url.pathname + (url.search || '') + url.hash;
        const current = window.location.pathname + window.location.search + window.location.hash;
        if (target !== current) {
          window.history.replaceState(null, '', target);
          setLoc({ pathname: url.pathname, search: url.search || '' });
        }
      } catch { /* noop */ }
    }
    if (resolved.notice) {
      const key = `${resolved.fullPath}|${resolved.notice}`;
      if (lastNoticeRef.current !== key) {
        lastNoticeRef.current = key;
        notify(resolved.notice, resolved.noticeTone || 'warn');
      }
    }
  }, [resolved, notify]);

  // 导览访问类步骤自动勾选
  useEffect(() => {
    if (resolved.kind === 'page' && resolved.page) {
      const key = `${resolved.path}`;
      if (lastGuidePathRef.current !== key) {
        lastGuidePathRef.current = key;
        guideVisit(resolved.path);
      }
    }
  }, [resolved]);

  const groups = useMemo(() => visibleNav(identity), [identity]);
  const currentBase = resolved.kind === 'page' || resolved.kind === 'no_permission' ? resolved.path : loc.pathname.replace(/\/+$/, '') || '/';
  const PageComp = resolved.kind === 'page' && resolved.page ? PAGE_COMPONENTS[resolved.page.path] : null;

  const switchIdentity = (next: Identity) => {
    if (next === identity) return;
    // 清空前主体的选中对象、弹窗、搜索、抽屉与 toast
    setSearchOpen(false);
    setDemoOpen(false);
    setMobileOpen(false);
    setToasts([]);
    lastNoticeRef.current = '';
    lastGuidePathRef.current = '';
    store.setIdentity(next);
    navigate(defaultLandingPath(next), { replace: true });
    notify(next === 'operator'
      ? '已切换为综合操作员：可访问全部 21 页、全部动作并查看成本'
      : '已切换为应用负责人（林晓 · A01 智能客服）：仅可访问授权应用相关页面，成本与系统页不可见', 'ok');
  };

  return (
    <div className={`v3-app ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <Sidebar
        groups={groups}
        currentBase={currentBase}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onNavigate={(p) => navigate(p)}
        onExpandSidebar={() => setCollapsed(false)}
      />
      <div className="v3-main">
        <Topbar
          state={state}
          identity={identity}
          onSwitchIdentity={switchIdentity}
          onOpenDemo={() => setDemoOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          onMenu={() => setMobileOpen(true)}
          onNavigate={(p) => navigate(p)}
        />
        <main className="v3-content" id="main-content">
          {resolved.kind === 'page' && resolved.page && PageComp && (
            <div className="v3-page-wrap" key={`${identity}:${identityEpoch}:${resolved.page.id}`}>
              <PageComp navigate={navigate} notify={notify} query={new URLSearchParams(resolved.query.toString())} />
            </div>
          )}
          {resolved.kind === 'page' && resolved.page && !PageComp && (
            <div className="v3-page" data-testid={`page-${resolved.page.id}`}>
              <PageHeader title={resolved.page.label} actions={<Tag tone="warn">组件未注册</Tag>} />
              <div className="v3-card"><div className="v3-card-b">页面 {resolved.page.id} 尚未注册组件（请在 pages 对应目录导出 pages 映射）。</div></div>
            </div>
          )}
          {resolved.kind === 'no_permission' && (
            <div className="v3-page-wrap" key={`${identity}:${identityEpoch}:forbidden:${resolved.path}`}>
              <NoPermissionPage identity={identity} forbiddenPath={resolved.forbiddenPath || resolved.fullPath} pageLabel={resolved.page?.label} onNavigate={navigate} />
            </div>
          )}
          {resolved.kind === 'not_found' && (
            <div className="v3-page-wrap" key={`${identity}:${identityEpoch}:404:${resolved.path}`}>
              <NotFoundPage path={resolved.path} identity={identity} onNavigate={navigate} />
            </div>
          )}
        </main>
      </div>

      <DemoDrawer open={demoOpen} onClose={() => setDemoOpen(false)} navigate={navigate} notify={notify} />
      <SearchModal open={searchOpen} onClose={() => setSearchOpen(false)} onNavigate={navigate} state={state} identity={identity} />
      <ToastHost toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}