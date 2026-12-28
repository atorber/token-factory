import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch, getToken, setToken, setForbiddenHandler, UserClaims } from './api';
import { FLOW, NAV } from './nav';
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

// M1 读动作映射（§4.4）：整对象读、无字段白名单。
const m1Actions: Record<string, string[]> = {
  'm1-supply': ['offer.read', 'demand.read', 'charge.read'],
  'm1-quality': ['recipe.read', 'baseline.read'],
  'm1-line': ['line.read'],
  'm1-capacity': ['capacity.read'],
};

// M2 读动作映射（M2-CONTRACTS §4.4）：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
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

// M3 读动作映射（M3-CONTRACTS §4.3）：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
// admin 无隐式财务权（usage.read/billing.read/account.read/export 需 finance/tenant_finance/ops 分授）。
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

// M4 读动作映射（M4-CONTRACTS §4.2）：菜单/路由可见性严格按当前 grants 实际可访问动作渲染。
// admin 无隐式财务权（bill.*/cost.*/profit.*/reconciliation.* 需 finance/tenant_finance/ops/owner 分授）。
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

export default function App() {
  const [user, setUser] = useState<UserClaims | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRoute] = useState('ops-overview');
  const [sideCollapsed, setSideCollapsed] = useState(false);
  const [flowOn, setFlowOn] = useState(true);
  const [flowDone, setFlowDone] = useState<Set<string>>(new Set());
  const [liveOn, setLiveOn] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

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
        if (me.user.tid) setRoute('ent-market');
        else if (!config.demo) setRoute('identity-factory');
      }
    } catch {
      setToken('');
      setUser(null);
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => { bootstrapAuth(); }, [bootstrapAuth]);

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
      setRoute('access-denied');
      void refresh();
    });
    return () => { active = false; setForbiddenHandler(null); };
  }, [user]);

  // Real SSE live subscription to Go backend /api/v1/stream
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
        if (!res.ok || !res.body) throw new Error('SSE unavailable');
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

  const go = useCallback((id: string, opts?: { flowStep?: boolean }) => {
    setRoute(id);
    if (opts?.flowStep) {
      setFlowOn(true);
      const idx = FLOW.findIndex(f => f.id === id);
      if (idx > 0) {
        setFlowDone(prev => {
          const next = new Set(prev);
          for (let i = 0; i < idx; i++) next.add(FLOW[i].id);
          return next;
        });
      }
    }
  }, []);

  const switchRole = async (targetUsername: 'admin' | 'guosen') => {
    try {
      const res = await apiFetch<{ token: string; user: UserClaims }>('/api/v1/auth/switch-demo', {
        method: 'POST',
        body: JSON.stringify({ username: targetUsername }),
      });
      setToken(res.token);
      setUser(res.user);
      const entRoutes = ['ent-market', 'ent-order', 'ent-key', 'ent-usage', 'ent-bill', 'ops-flow'];
      if (targetUsername === 'guosen' && !entRoutes.includes(route)) {
        setRoute('ent-market');
      } else if (targetUsername === 'admin' && entRoutes.includes(route) && route !== 'ops-flow') {
        setRoute('ops-overview');
      }
      notify(`已切换真实 JWT 会话：${res.user.name}（${res.user.tname}）`, 'ok');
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
      setUser(res.user);
      setRoute(res.user.tid ? 'ent-market' : demo ? 'ops-overview' : 'identity-factory');
      setPassword('');
      notify(`欢迎回来，${res.user.name}`, 'ok');
    } catch (err: any) {
      setLoginErr(err.message);
    }
  };

  const logout = () => {
    setToken('');
    setUser(null);
    notify('已退出登录');
  };

  const resetData = async () => {
    try {
      await apiFetch('/api/v1/system/reset', { method: 'POST' });
      notify('平台内存与持久化快照已重置为初始基线', 'ok');
      setLiveTick(t => t + 1);
    } catch (e: any) {
      notify(e.message, 'err');
    }
  };

  if (!authReady) {
    return <div className="login-page"><div style={{ color: '#fff' }}>正在连接 Token 工厂 Go 服务…</div></div>;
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

  let curGroup = '';
  let curTitle = '';
  NAV.forEach(g => g.items.forEach(i => { if (i.id === route) { curGroup = g.group; curTitle = i.tx; } }));

  const commonProps = { go, notify, liveTick };

  const visible = (id: string) => {
    if (identityActions[id]) {
      return access?.subject === user.sub && factoryAccess(access, identityActions[id]);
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
    return isOps || id.startsWith('ent-') || id === 'ops-flow';
  };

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
      default: return <OpsOverviewPage {...commonProps} />;
    }
  };

  return (
    <div className="app">
      <aside className={`side ${sideCollapsed ? 'collapsed' : ''}`}>
        <div className="side-logo">
          <div className="mark">TF</div>
          <span className="t">Token 工厂平台</span>
        </div>
        <nav className="side-nav">
          {NAV.map(g => {
            const items = g.items.filter(i => visible(i.id));
            if (!items.length) return null;
            return (
              <div className="nav-group" key={g.group}>
                <div className="gt">{g.group}</div>
                {items.map(i => (
                  <button key={i.id} className={`nav-item ${route === i.id ? 'active' : ''}`} onClick={() => go(i.id)} title={i.tx}>
                    <span className="ic">{i.ic}</span>
                    <span className="tx">{i.tx}</span>
                    {i.badge && <span className="bd">{i.badge}</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <i className={`live-dot ${sseConnected ? '' : 'off'}`} />
          <span>{sseConnected ? 'Go 后端已连接 · SSE 实时' : 'SSE 已暂停/重连中'}</span>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <button className="tb-btn" onClick={() => setSideCollapsed(!sideCollapsed)} title="折叠侧边栏">☰</button>
          <div className="crumb"><span>{curGroup}</span><span>/</span><b>{curTitle}</b></div>
          <div className="sp" />
          {demo && <div className="role-sw" title="切换真实 JWT 演示身份">
            <button className={isOps ? 'on' : ''} onClick={() => switchRole('admin')}>运营视角 (admin)</button>
            <button className={!isOps ? 'on' : ''} onClick={() => switchRole('guosen')}>企业视角 (国信证券)</button>
          </div>}
          <button className={`tb-btn ${flowOn ? 'on' : ''}`} onClick={() => setFlowOn(!flowOn)}>🧭 闭环引导</button>
          <button className="tb-btn" onClick={() => setLiveOn(!liveOn)}>{liveOn ? '⏸ 暂停 SSE' : '▶ 开启 SSE'}</button>
          {demo && isOps && <button className="tb-btn" onClick={resetData} title="重置测试数据">↺ 重置数据</button>}
          <button className="avatar" title={`${user.name} · ${user.tname}（点击退出登录）`} onClick={logout}>{user.avatar}</button>
        </header>

        <main className="content">
          {flowOn && (
            <div className="flowbar">
              <span className="ft">业务闭环</span>
              {FLOW.map((f, i) => {
                const on = f.id === route;
                const done = flowDone.has(f.id);
                const disabled = !isOps && !f.id.startsWith('ent-');
                return (
                  <React.Fragment key={f.id}>
                    {i > 0 && <span className="fa">›</span>}
                    <button
                      className={`fs ${on ? 'on' : done ? 'done' : ''}`}
                      style={disabled ? { opacity: 0.45 } : undefined}
                      onClick={() => {
                        if (disabled) {
                          notify('该步骤属于平台运营视角，请先切换到运营视角', 'warn');
                          return;
                        }
                        go(f.id, { flowStep: true });
                      }}
                      title={`${f.name}：${f.desc}`}
                    >
                      {done && !on ? '✓ ' : ''}{f.short}
                    </button>
                  </React.Fragment>
                );
              })}
              <button className="fx" onClick={() => setFlowOn(false)}>收起 ✕</button>
            </div>
          )}

          <React.Fragment key={user.sub}>{renderPage()}</React.Fragment>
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
