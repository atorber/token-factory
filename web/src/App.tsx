import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { apiFetch, getToken, setToken, setForbiddenHandler, UserClaims } from './api';
import {
  ENTERPRISE_NAV, FLOW_ROUTE, FLOW, NAV_GROUPS, NavGroup, NavItem, NavTab,
  entryOfRoute, pathOfRoute, resolvePath, routeMeta,
} from './nav';
import {
  ResClusterPage, ResNodePage, ModelListPage, ModelDeployPage, ModelEndpointPage, ModelEvalPage,
} from './pages/ComputeModelPages';
import {
  ProdRealtimePage, ProdBatchPage, ProdRoutePage, ProdCapacityPage, GoodsListPage, GoodsPricePage, GoodsPackagePage,
} from './pages/ProdCatalogPages';
import {
  EntMarketPage, EntOrderPage, EntKeyPage, EntUsagePage, EntBillPage,
} from './pages/EnterprisePages';
import {
  OpsOverviewPage, OpsFlowPage, OpsTenantPage, OpsAlertPage, OpsAuditPage,
} from './pages/OpsPages';
import {
  FactoryPage, DepartmentsPage, MembersPage, RolesPage, AuditPage,
} from './identity/IdentityPages';
import {
  SupplyPage, QualityPage, LinePage, CapacityPage,
} from './m1';
import {
  CustomerPage, OpportunityPage, RequirementPage, QuotePage, PricePage,
  ContractPage, ProjectPage, PlanPage, LowHitPage, CapacityLedgerPage, ReservationPage,
} from './m2';
import {
  TracePage, BatchPage, PolicyPage, ReplayPage,
  PricePublishPage, DiscountPage, PackagePage,
  UsagePage, ChargePage, AccountPage, ReconciliationPage, ExportPage,
  EntConsolePage,
} from './m3';
import {
  BillingPage, ReconciliationPage as M4ReconciliationPage, CostPage, ProfitPage, EntConsolePage as M4EntConsolePage,
} from './m4';

interface ToastItem {
  id: number;
  msg: string;
  type: '' | 'ok' | 'err' | 'warn';
}

interface AccessContext {
  subject: string;
  factoryId: string;
  members: { subject: string; department: string; enabled: boolean; factoryId: string }[];
  grants: {
    subject: string; department: string; action: string; effect: string; revoked: boolean; fields: string[];
    scope: { factoryId: string; tenantId: string; projectId: string; resourceId: string };
  }[];
}

const identityActions: Record<string, string> = {
  'identity-factory': 'factory.read',
  'identity-departments': 'department.manage',
  'identity-members': 'member.manage',
  'identity-roles': 'grant.manage',
  'identity-audit': 'audit.read',
};

// 算力/生产读动作映射：整对象读、无字段白名单。
const m1Actions: Record<string, string[]> = {
  'm1-supply': ['offer.read', 'demand.read', 'charge.read'],
  'm1-quality': ['recipe.read', 'baseline.read'],
  'm1-line': ['line.read'],
  'm1-capacity': ['capacity.read'],
};

// 客户与销售读动作映射：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
const m2Actions: Record<string, string[]> = {
  'm2-customer': ['customer.read'],
  'm2-opportunity': ['opportunity.read'],
  'm2-requirement': ['requirement.read'],
  'm2-quote': ['quote.read'],
  'm2-price': ['price.read'],
  'm2-contract': ['contract.read'],
  'm2-project': ['entitlement.read'],
  'm2-plan': ['plan.read'],
  'm2-lowhit': ['capacity.read'],
  'm2-capacity': ['capacity.read'],
  'm2-reservation': ['reservation.read'],
};

// 生产调度/计量读动作映射：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
// 无隐式财务权（usage.read/billing.read/account.read/export 需按角色授权）。
const m3Actions: Record<string, string[]> = {
  'm3-trace': ['routing.trace', 'request.read'],
  'm3-batch': ['batch.read', 'batch.write'],
  'm3-policy': ['routing.policy'],
  'm3-replay': ['routing.replay'],
  'm3-price-publish': ['price.read', 'price.publish'],
  'm3-discount': ['discount.submit'],
  'm3-package': ['package.manage', 'entitlement.read'],
  'm3-usage': ['usage.read'],
  'm3-charge': ['billing.read'],
  'm3-account': ['account.read', 'account.manage'],
  'm3-reconcile': ['billing.read', 'usage.read'],
  'm3-export': ['export'],
  'm3-ent-account': ['usage.read', 'billing.read', 'account.read'],
};

// 成本利润/账单读动作映射：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
// 无隐式财务权（bill.*/cost.*/profit.*/reconciliation.* 需按角色授权）。
const m4Actions: Record<string, string[]> = {
  'm4-bill': ['bill.read', 'bill.close', 'bill.adjust', 'bill.pay', 'bill.invoice'],
  'm4-reconcile': ['reconciliation.read', 'reconciliation.write'],
  'm4-cost': ['cost.read', 'cost.import', 'cost.allocate', 'profit.read'],
  'm4-profit': ['profit.read', 'analytics.read'],
  'm4-ent-bill': ['bill.read', 'profit.read'],
};

// 读动作按完整 grant 判定：任一对象内动作命中 allow 即可进入（deny 由后端在响应层收紧）。
// 无 isOps 兜底：admin 不隐式获得财务/业务读权，后端起 403 的动作不渲染为可访问菜单。
function actionReadable(me: AccessContext | null, subject: string, actions: string[]) {
  if (!me) return false;
  return me.grants.some(g => !g.revoked && g.subject === subject && actions.includes(g.action) &&
    g.scope.factoryId === me.factoryId &&
    me.members.some(m => m.enabled && m.subject === subject && m.factoryId === me.factoryId && m.department === g.department) &&
    g.effect === 'allow');
}

// Identity administration targets the factory itself. A narrower grant
// cannot be widened into a factory-wide permission by the menu.
function factoryAccess(me: AccessContext, action: string) {
  const matches = me.grants.filter(g => !g.revoked && g.subject === me.subject &&
    g.action === action && g.scope.factoryId === me.factoryId &&
    !g.scope.tenantId && !g.scope.projectId && !g.scope.resourceId &&
    me.members.some(m => m.enabled && m.subject === me.subject &&
      m.factoryId === me.factoryId && m.department === g.department));
  return matches.some(g => g.effect === 'allow') &&
    !matches.some(g => g.effect === 'deny' && !g.fields.length);
}

const ENTERPRISE_ROLES = new Set(['enterprise_admin', 'developer', 'tenant_admin', 'tenant_finance']);

// 旧入口按业务语言改写后的术语与标签（兼容旧路由到新 Tab）。
const legacyRouteLabel: Record<string, string> = {
  'm2-lowhit': '缓存压力测试',
  'm3-charge': '费用明细',
  'prod-capacity': '产能总览',
};

function tabLabel(tab: NavTab) {
  return legacyRouteLabel[tab.id] || tab.label;
}

export default function App() {
  const [user, setUser] = useState<UserClaims | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRouteState] = useState('');
  const [sideCollapsed, setSideCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [helpOpen, setHelpOpen] = useState(false);
  const [flowDone, setFlowDone] = useState<Set<string>>(new Set());
  const [liveOn, setLiveOn] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const explicitRouteRef = useRef(false);
  const urlSyncingRef = useRef(false);

  // Login form
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [demo, setDemo] = useState(false);
  const [loginErr, setLoginErr] = useState('');

  const notify = useCallback((msg: string, type: '' | 'ok' | 'err' | 'warn' = '') => {
    const id = Date.now() + Math.random();
    setToasts(prev => [...prev, { id, msg, type }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 2600);
  }, []);

  // 浏览器路径/旧路由兼容：启动时解析并重定向到新入口规范路径（保留查询参数）。
  const applyLocation = useCallback((push: boolean) => {
    const res = resolvePath(window.location.pathname);
    if (res.found && res.redirect) {
      const target = res.redirect + window.location.search + window.location.hash;
      if (push) window.history.replaceState({ route: res.route }, '', target);
      else window.history.pushState({ route: res.route }, '', target);
    }
    if (res.found) {
      explicitRouteRef.current = true;
      urlSyncingRef.current = true;
      setRouteState(res.route);
      setTimeout(() => { urlSyncingRef.current = false; }, 0);
      return true;
    }
    if (window.location.pathname !== '/' && window.location.pathname !== '/index.html') {
      // 未知路径按无权限/不存在处理，不静默扩权。
      explicitRouteRef.current = true;
      urlSyncingRef.current = true;
      setRouteState(window.location.pathname.replace(/^\/+/, ''));
      setTimeout(() => { urlSyncingRef.current = false; }, 0);
      return true;
    }
    return false;
  }, []);

  const bootstrapAuth = useCallback(async () => {
    try {
      const config = await apiFetch<{demo: boolean}>('/healthz');
      setDemo(config.demo === true);
      if (!getToken()) {
        if (!config.demo) return;
        // Auto-sign into demo platform ops account for zero-friction single-machine launch
        const res = await apiFetch<{ token: string; user: UserClaims }>('/api/v1/auth/switch-demo', {
          method: 'POST',
          body: JSON.stringify({ username: 'admin' }),
        });
        setToken(res.token);
        setUser(res.user);
      } else {
        const me = await apiFetch<{ user: UserClaims }>('/api/v1/auth/me');
        setUser(me.user);
      }
    } catch {
      setToken('');
      setUser(null);
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    const hasExplicit = applyLocation(false);
    if (!hasExplicit) {
      // 根路径/首页：等待登录与权限加载后按角色落地。
      explicitRouteRef.current = false;
      setRouteState('');
    }
    bootstrapAuth();
    const onPop = () => {
      const found = applyLocation(false);
      if (!found) {
        explicitRouteRef.current = false;
        setRouteState('');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [applyLocation, bootstrapAuth]);

  const [access, setAccess] = useState<AccessContext | null>(null);
  useEffect(() => {
    setAccess(null);
    if (!user) return;
    let active = true;
    const refresh = async () => {
      try {
        const me = await apiFetch<AccessContext>('/api/v2/me');
        if (active && me.subject === user.sub) setAccess(me);
      } catch {
        if (active) {
          setToken('');
          setUser(null);
        }
      }
    };
    void refresh();
    setForbiddenHandler(() => {
      setAccess(null);
      setRouteState('access-denied');
      void refresh();
    });
    return () => { active = false; setForbiddenHandler(null); };
  }, [user]);

  // Real SSE live subscription to the platform stream
  useEffect(() => {
    if (!user || !liveOn) {
      setSseConnected(false);
      return;
    }
    // EventSource cannot attach a bearer header. Keep the JWT out of URLs.
    const controller = new AbortController();
    const { signal } = controller;
    let retry: number | undefined;
    const connect = async () => {
      try {
        const res = await fetch('/api/v1/stream', {
          headers: { Authorization: 'Bearer ' + getToken() }, signal,
        });
        if (res.status === 401 || res.status === 403) return;
        if (!res.ok || !res.body) throw new Error('stream unavailable');
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        setSseConnected(true);
        let buffer = '';
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          if (frames.some(frame => frame.startsWith('data:'))) setLiveTick(t => t + 1);
        }
      } catch {
        // Retry transient transport errors while the same session is active.
      } finally {
        if (!signal.aborted) setSseConnected(false);
      }
      if (!signal.aborted) retry = window.setTimeout(connect, 3000);
    };
    void connect();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      setSseConnected(false);
    };
  }, [user, liveOn]);

  const isOps = user?.role === 'platform_admin' || user?.role === 'ops_operator';
  const isEnterpriseRole = !!user && (!!user.tid || ENTERPRISE_ROLES.has(user.role));

  const visible = useCallback((id: string) => {
    if (id === FLOW_ROUTE) return demo;
    if (!user) return false;
    const isEnterpriseRoute = routeMeta(id)?.enterprise || id.startsWith('ent-');
    // 企业/租户角色仅展示企业控制台入口，不展示工厂内部组；内部角色不展示企业控制台。
    if (isEnterpriseRole && !isEnterpriseRoute && id !== FLOW_ROUTE) return false;
    if (!isEnterpriseRole && !isOps && isEnterpriseRoute) return false;
    if (identityActions[id]) {
      return access?.subject === user.sub && !!access && factoryAccess(access, identityActions[id]);
    }
    if (m1Actions[id]) {
      return actionReadable(access, user.sub, m1Actions[id]);
    }
    if (m2Actions[id]) {
      return actionReadable(access, user.sub, m2Actions[id]);
    }
    if (m3Actions[id]) {
      return actionReadable(access, user.sub, m3Actions[id]);
    }
    if (m4Actions[id]) {
      return actionReadable(access, user.sub, m4Actions[id]);
    }
    if (id === 'ops-overview' || id === 'ops-alert' || id === 'ops-audit' || id === 'ops-tenant' ||
      id === 'prod-capacity' || id === 'goods-list' || id === 'goods-price' || id === 'goods-package' ||
      id.startsWith('ent-') || id === 'ops-flow') {
      return isOps || isEnterpriseRole;
    }
    // 其余旧版页面（算力、模型、生产）沿用既有可见性：平台运营可见。
    return isOps;
  }, [access, demo, isEnterpriseRole, isOps, user]);

  const navGroups = useMemo<NavGroup[]>(() => (isEnterpriseRole ? ENTERPRISE_NAV : NAV_GROUPS), [isEnterpriseRole]);

  const visibleTab = useCallback((tab: NavTab) => visible(tab.id), [visible]);

  const navWithVisible = useMemo(() => navGroups.map(g => ({
    ...g,
    items: g.items
      .map(item => ({ item, tabs: item.tabs.filter(visibleTab) }))
      .filter(x => x.tabs.length > 0),
  })).filter(g => g.items.length > 0), [navGroups, visibleTab]);

  const firstVisibleRoute = useCallback(() => {
    if (!demo && !isEnterpriseRole && visible('identity-factory')) return 'identity-factory';
    for (const g of navWithVisible) {
      for (const { tabs } of g.items) {
        if (tabs.length) return tabs[0].id;
      }
    }
    return '';
  }, [demo, isEnterpriseRole, navWithVisible, visible]);

  // 登录后/切换角色/无显式路径时，落到当前角色有权访问的首页。
  useEffect(() => {
    if (!user || !access) return;
    if (route === '' && !explicitRouteRef.current) {
      const target = firstVisibleRoute();
      if (target) {
        const canonical = pathOfRoute(target);
        if (window.location.pathname !== canonical) {
          window.history.replaceState({ route: target }, '', canonical + window.location.search);
        }
        urlSyncingRef.current = true;
        setRouteState(target);
        setTimeout(() => { urlSyncingRef.current = false; }, 0);
      } else {
        urlSyncingRef.current = true;
        setRouteState('access-denied');
        setTimeout(() => { urlSyncingRef.current = false; }, 0);
      }
    }
  }, [access, firstVisibleRoute, route, user]);

  // 当前所在分组自动展开。
  const activeMeta = routeMeta(route) || (route === FLOW_ROUTE ? {
    route: FLOW_ROUTE, groupId: 'help', group: '帮助', entryId: 'help-flow', entry: '流程演示',
    tab: '流程演示', path: '/help/flow', legacyPath: '/ops-flow', enterprise: false,
  } : null);
  const activeGroupId = activeMeta?.groupId || '';

  useEffect(() => {
    if (!activeGroupId) return;
    setCollapsedGroups(prev => {
      if (!prev.has(activeGroupId)) return prev;
      const next = new Set(prev);
      next.delete(activeGroupId);
      return next;
    });
  }, [activeGroupId]);

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const go = useCallback((id: string, opts?: { flowStep?: boolean; replace?: boolean }) => {
    setRouteState(id);
    if (opts?.flowStep) {
      const idx = FLOW.findIndex(f => f.id === id);
      if (idx > 0) {
        setFlowDone(prev => {
          const next = new Set(prev);
          for (let i = 0; i < idx; i++) next.add(FLOW[i].id);
          return next;
        });
      }
    }
    if (id === 'access-denied' || !routeMeta(id) && id !== FLOW_ROUTE) {
      // 内部状态路由不写 URL
    } else {
      const path = pathOfRoute(id);
      if (window.location.pathname !== path || window.location.search) {
        const url = path;
        if (opts?.replace) window.history.replaceState({ route: id }, '', url);
        else window.history.pushState({ route: id }, '', url);
      }
    }
    setMobileNavOpen(false);
  }, []);

  const switchRole = async (targetUsername: 'admin' | 'guosen') => {
    try {
      const res = await apiFetch<{ token: string; user: UserClaims }>('/api/v1/auth/switch-demo', {
        method: 'POST',
        body: JSON.stringify({ username: targetUsername }),
      });
      setToken(res.token);
      explicitRouteRef.current = false;
      setAccess(null);
      setUser(res.user);
      setRouteState('');
      notify(`已切换演示身份：${res.user.name}（${res.user.tname}）`, 'ok');
    } catch (e: any) {
      notify(e.message, 'err');
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr('');
    try {
      const res = await apiFetch<{ token: string; user: UserClaims }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(res.token);
      explicitRouteRef.current = false;
      setAccess(null);
      setUser(res.user);
      setRouteState('');
      setPassword('');
      notify(`欢迎回来，${res.user.name}`, 'ok');
    } catch (err: any) {
      setLoginErr(err.message);
    }
  };

  const logout = () => {
    setToken('');
    setUser(null);
    setAccess(null);
    explicitRouteRef.current = false;
    setRouteState('');
    window.history.replaceState(null, '', '/');
    notify('已退出登录');
  };

  const resetData = async () => {
    try {
      await apiFetch('/api/v1/system/reset', { method: 'POST' });
      notify('演示数据已重置为初始状态', 'ok');
      setLiveTick(t => t + 1);
    } catch (e: any) {
      notify(e.message, 'err');
    }
  };

  if (!authReady) {
    return <div className="login-page"><div style={{ color: '#fff' }}>正在连接平台服务…</div></div>;
  }

  if (!user) {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="flex-c gap12 mb16">
            <div style={{ width: 38, height: 38, borderRadius: 9, background: 'linear-gradient(135deg,#4d86ff,#7a5af8)', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700 }}>TF</div>
            <div>
              <div style={{ fontSize: 18, fontWeight: 600 }}>Token 工厂管理平台</div>
              <div className="sub">企业级 Token 生产、供应、交易与消费一体化平台</div>
            </div>
          </div>
          {loginErr && <div className="alert err"><span className="ai">⛔</span><div>{loginErr}</div></div>}
          <form onSubmit={handleLogin}>
            <div className="mb12">
              <div className="sub mb8">账号</div>
              <input className="inp w-full" value={username} onChange={e => setUsername(e.target.value)} />
            </div>
            <div className="mb16">
              <div className="sub mb8">密码</div>
              <input className="inp w-full" type="password" value={password} onChange={e => setPassword(e.target.value)} />
            </div>
            <button className="btn pri lg w-full" type="submit">登录平台</button>
          </form>
        </div>
      </div>
    );
  }

  const commonProps = { go, notify, liveTick };

  const renderPage = () => {
    if (route === 'access-denied' || !visible(route)) {
      return <div className="alert warn">{access ? '当前权限无法访问此页面，请从左侧选择其他页面。' : '正在读取权限…'}</div>;
    }
    switch (route) {
      case 'ops-overview': return <OpsOverviewPage {...commonProps} />;
      case 'ops-flow': return <OpsFlowPage {...commonProps} flowDone={flowDone} onResetFlow={() => { setFlowDone(new Set()); notify('已重置演示进度'); }} />;
      case 'res-cluster': return <ResClusterPage {...commonProps} />;
      case 'res-node': return <ResNodePage {...commonProps} />;
      case 'model-list': return <ModelListPage {...commonProps} />;
      case 'model-deploy': return <ModelDeployPage {...commonProps} />;
      case 'model-endpoint': return <ModelEndpointPage {...commonProps} />;
      case 'model-eval': return <ModelEvalPage {...commonProps} />;
      case 'prod-realtime': return <ProdRealtimePage {...commonProps} />;
      case 'prod-batch': return <ProdBatchPage {...commonProps} />;
      case 'prod-route': return <ProdRoutePage {...commonProps} />;
      case 'prod-capacity': return <ProdCapacityPage {...commonProps} />;
      case 'goods-list': return <GoodsListPage {...commonProps} />;
      case 'goods-price': return <GoodsPricePage {...commonProps} />;
      case 'goods-package': return <GoodsPackagePage {...commonProps} />;
      case 'ent-market': return <EntMarketPage {...commonProps} />;
      case 'ent-order': return <EntOrderPage {...commonProps} />;
      case 'ent-key': return <EntKeyPage {...commonProps} />;
      case 'ent-usage': return <EntUsagePage {...commonProps} />;
      case 'ent-bill': return <EntBillPage {...commonProps} />;
      case 'ops-tenant': return <OpsTenantPage {...commonProps} />;
      case 'ops-alert': return <OpsAlertPage {...commonProps} />;
      case 'ops-audit': return <OpsAuditPage {...commonProps} />;
      case 'identity-factory': return <FactoryPage {...commonProps} />;
      case 'identity-departments': return <DepartmentsPage {...commonProps} />;
      case 'identity-members': return <MembersPage {...commonProps} />;
      case 'identity-roles': return <RolesPage {...commonProps} />;
      case 'identity-audit': return <AuditPage {...commonProps} />;
      case 'm1-supply': return <SupplyPage {...commonProps} />;
      case 'm1-quality': return <QualityPage {...commonProps} />;
      case 'm1-line': return <LinePage {...commonProps} />;
      case 'm1-capacity': return <CapacityPage {...commonProps} />;
      case 'm2-customer': return <CustomerPage {...commonProps} />;
      case 'm2-opportunity': return <OpportunityPage {...commonProps} />;
      case 'm2-requirement': return <RequirementPage {...commonProps} />;
      case 'm2-quote': return <QuotePage {...commonProps} />;
      case 'm2-price': return <PricePage {...commonProps} />;
      case 'm2-contract': return <ContractPage {...commonProps} />;
      case 'm2-project': return <ProjectPage {...commonProps} />;
      case 'm2-plan': return <PlanPage {...commonProps} />;
      case 'm2-lowhit': return <LowHitPage {...commonProps} />;
      case 'm2-capacity': return <CapacityLedgerPage {...commonProps} />;
      case 'm2-reservation': return <ReservationPage {...commonProps} />;
      case 'm3-trace': return <TracePage {...commonProps} />;
      case 'm3-batch': return <BatchPage {...commonProps} />;
      case 'm3-policy': return <PolicyPage {...commonProps} />;
      case 'm3-replay': return <ReplayPage {...commonProps} />;
      case 'm3-price-publish': return <PricePublishPage {...commonProps} />;
      case 'm3-discount': return <DiscountPage {...commonProps} />;
      case 'm3-package': return <PackagePage {...commonProps} />;
      case 'm3-usage': return <UsagePage {...commonProps} />;
      case 'm3-charge': return <ChargePage {...commonProps} />;
      case 'm3-account': return <AccountPage {...commonProps} />;
      case 'm3-reconcile': return <ReconciliationPage {...commonProps} />;
      case 'm3-export': return <ExportPage {...commonProps} />;
      case 'm3-ent-account': return <EntConsolePage {...commonProps} />;
      case 'm4-bill': return <BillingPage {...commonProps} />;
      case 'm4-reconcile': return <M4ReconciliationPage {...commonProps} />;
      case 'm4-cost': return <CostPage {...commonProps} />;
      case 'm4-profit': return <ProfitPage {...commonProps} />;
      case 'm4-ent-bill': return <M4EntConsolePage {...commonProps} />;
      default: return route === '' ? <div className="empty">正在加载当前身份的工作台…</div> : <div className="alert warn">当前权限无法访问此页面，请从左侧选择其他页面。</div>;
    }
  };

  const activeEntry = entryOfRoute(route);
  const entryTabs: NavTab[] = activeEntry ? activeEntry.item.tabs.filter(visibleTab) : [];
  const showEntryTabs = !!activeEntry && activeEntry.item.tabs.length > 1 && entryTabs.length > 0 && route !== FLOW_ROUTE;

  const crumbGroup = activeMeta?.group || '';
  const crumbEntry = activeEntry?.item.tx || activeMeta?.entry || '';
  const crumbTab = activeMeta && activeEntry && activeEntry.item.tabs.length > 1 ? tabLabel({
    id: activeMeta.route, label: activeMeta.tab, path: activeMeta.path,
  }) : '';

  const renderNavGroups = () => navWithVisible.map(g => {
    const collapsed = collapsedGroups.has(g.id);
    const hasActive = g.id === activeGroupId;
    return (
      <div className={`nav-group ${collapsed ? 'is-collapsed' : ''}`} key={g.id}>
        <button
          type="button"
          className={`gt gt-btn ${hasActive ? 'active-group' : ''}`}
          onClick={() => toggleGroup(g.id)}
          aria-expanded={!collapsed}
          aria-controls={`nav-group-${g.id}`}
          title={`${collapsed ? '展开' : '折叠'}${g.group}`}
        >
          <span className="gt-text">{g.group}</span>
          <span className="gt-arrow" aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
        </button>
        {!collapsed && (
          <div id={`nav-group-${g.id}`} className="nav-items">
            {g.items.map(({ item, tabs }) => {
              const active = activeEntry?.item.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${active ? 'active' : ''}`}
                  onClick={() => go(tabs[0].id)}
                  title={`${item.tx}${item.tabs.length > 1 ? `（${tabs.map(t => tabLabel(t)).join(' / ')}）` : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <span className="ic" aria-hidden="true">{item.ic}</span>
                  <span className="tx">{item.tx}</span>
                  {item.tabs.length > 1 && <span className="bd" aria-hidden="true">{tabs.length}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  });

  return (
    <div className="app">
      {mobileNavOpen && <div className="side-mask" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`side ${sideCollapsed ? 'collapsed' : ''} ${mobileNavOpen ? 'mobile-open' : ''}`}>
        <div className="side-logo">
          <div className="mark">TF</div>
          <span className="t">Token 工厂平台</span>
        </div>
        <nav className="side-nav" aria-label="主导航">
          {navWithVisible.length > 0 ? renderNavGroups() : (
            <div className="nav-empty">当前身份暂无可访问的菜单</div>
          )}
        </nav>
        <div className="side-foot">
          <i className={`live-dot ${sseConnected ? '' : 'off'}`} />
          <span>{sseConnected ? '实时数据已连接' : '实时连接已暂停，重连中'}</span>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <button className="tb-btn mobile-only" onClick={() => setMobileNavOpen(!mobileNavOpen)} title="打开导航" aria-label="打开导航">☰</button>
          <button className="tb-btn desktop-only" onClick={() => setSideCollapsed(!sideCollapsed)} title="折叠侧边栏" aria-label="折叠侧边栏">☰</button>
          <div className="crumb" aria-label="当前位置">
            <span>{crumbGroup}</span><span>/</span><b>{crumbEntry || (route === FLOW_ROUTE ? '流程演示' : '')}</b>
            {crumbTab && <><span>/</span><span>{crumbTab}</span></>}
          </div>
          <div className="sp" />
          {demo && <div className="role-sw" title="切换演示身份">
            <button className={!isEnterpriseRole ? 'on' : ''} onClick={() => switchRole('admin')}>运营视角 (admin)</button>
            <button className={isEnterpriseRole ? 'on' : ''} onClick={() => switchRole('guosen')}>企业视角 (国信证券)</button>
          </div>}
          <div className="help-menu">
            <button className="tb-btn" onClick={() => setHelpOpen(!helpOpen)} aria-expanded={helpOpen} aria-haspopup="menu" title="帮助">❓ 帮助</button>
            {helpOpen && (
              <div className="help-pop" role="menu">
                <div className="help-pop-t">使用帮助</div>
                <div className="help-pop-d">如需查看端到端业务流程，可在演示环境打开流程演示。</div>
                {demo ? (
                  <button
                    role="menuitem"
                    className="help-pop-item"
                    onClick={() => { setHelpOpen(false); go(FLOW_ROUTE); }}
                  >🧭 流程演示</button>
                ) : (
                  <div className="help-pop-d">请在演示环境中查看流程演示。</div>
                )}
              </div>
            )}
          </div>
          <button className="tb-btn" onClick={() => setLiveOn(!liveOn)}>{liveOn ? '⏸ 暂停实时更新' : '▶ 开启实时更新'}</button>
          {demo && isOps && <button className="tb-btn" onClick={resetData} title="重置演示数据">↺ 重置数据</button>}
          <button className="avatar" title={`${user.name} · ${user.tname}（点击退出登录）`} onClick={logout}>{user.avatar}</button>
        </header>

        <main className="content">
          {showEntryTabs && activeEntry && (
            <div className="tabs entry-tabs" role="tablist" aria-label={`${activeEntry.item.tx}标签页`}>
              {entryTabs.map(t => {
                const on = t.id === route;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className={on ? 'on' : ''}
                    onClick={() => go(t.id)}
                  >{tabLabel(t)}</button>
                );
              })}
            </div>
          )}
          {route === FLOW_ROUTE && (
            <div className="tabs entry-tabs" role="tablist" aria-label="帮助标签页">
              <button type="button" role="tab" aria-selected="true" className="on">流程演示</button>
              <button type="button" role="tab" aria-selected="false" onClick={() => go('ops-overview')}>返回经营总览</button>
            </div>
          )}
          <React.Fragment key={`${user.sub}:${route}`}>{renderPage()}</React.Fragment>
        </main>
      </div>

      <div className="toast-wrap">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.type}`}>
            <span>{{ ok: '✓', err: '✕', warn: '!', '': 'ℹ' }[t.type]}</span>
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
    </div>
  );
}