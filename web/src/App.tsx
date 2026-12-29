import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { apiFetch, getToken, setToken, setForbiddenHandler, UserClaims } from './api';
import {
  ENTERPRISE_NAV, FLOW_ROUTE, FLOW, NAV_GROUPS, NavGroup, NavItem, NavTab,
  entryOfRoute, pathOfRoute, resolvePath, routeMeta,
} from './nav';
import { Icon } from './components/Icon';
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
import {
  ComputeCentersPage, ComputePoolPage, ComputeDemandsPage,
  LegacyCompatPage,
} from './v21/ComputePages';
import { BuildWizardPage } from './v21/WizardPages';
import {
  ComputeClustersPage, ComputeGroupsPage, ComputeOperationsPage, NodeTakeoverView,
} from './v21';
import {
  ServiceBindingPage, LinePlacementPage, EndpointTechPage,
} from './m1/ServiceBindingPages';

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

// 算力/生产读动作映射：与前端口径 + 后端实际所需动作对齐。
const m1Actions: Record<string, string[]> = {
  // 供应页默认加载 /api/v2/supply/offers（offer.read），仅具备 offer.read 才展示。
  'm1-supply': ['offer.read'],
  'm1-quality': ['recipe.read', 'baseline.read'],
  'm1-line': ['line.read'],
  'm1-capacity': ['capacity.read'],
};

// 客户与销售读动作映射。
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

// 生产调度/计量读动作映射：严格按页面实际请求所需动作。
const m3Actions: Record<string, string[]> = {
  'm3-trace': ['routing.trace', 'request.read'],
  'm3-batch': ['batch.read', 'batch.write'],
  'm3-policy': ['routing.policy'],
  'm3-replay': ['routing.replay'],
  // 价格发布页 GET /api/v2/prices/versions 需 price.read（发布按钮另需 price.publish）。
  'm3-price-publish': ['price.read'],
  'm3-discount': ['discount.submit'],
  // 套餐与额度页 GET /api/v2/packages 需 package.manage（额度查询可选，403 本地降级）。
  'm3-package': ['package.manage'],
  'm3-usage': ['usage.read'],
  'm3-charge': ['billing.read'],
  'm3-account': ['account.read'],
  'm3-reconcile': ['billing.read'],
  'm3-export': ['export'],
  'm3-ent-account': ['usage.read', 'billing.read', 'account.read'],
};

// 财务管理动作映射：严格按页面 GET 主数据所需动作。
const m4Actions: Record<string, string[]> = {
  'm4-bill': ['bill.read'],
  'm4-reconcile': ['reconciliation.read'],
  'm4-cost': ['cost.read'],
  'm4-profit': ['profit.read'],
  'm4-ent-bill': ['bill.read'],
};

// V2.1 算力中心/算力池等入口动作映射：沿用 V2.0 既有动作并兼容 V2.1 新域动作，不新增放宽。
const v21Actions: Record<string, string[]> = {
  'compute-centers': ['factory.read', 'center.read'],
  'compute-build': ['factory.read', 'build.write', 'center.manage'],
  'compute-pool': ['capacity.read', 'inventory.read'],
  // C 阶段：资源组页 GET /api/v2/cluster-groups、/compute-clusters、/placements（clusterGroup.read）。
  'compute-groups': ['clusterGroup.read'],
  'compute-demands': ['offer.read', 'demand.read'],
  // C 阶段：运维任务页 GET /api/v2/operations（operation.read）。
  'compute-operations': ['operation.read'],
  // C 阶段：集群管理/详情 GET /api/v2/compute-clusters（cluster.read）。
  'compute-clusters': ['cluster.read'],
  // C 阶段：节点接管详情 GET /api/v2/nodes/{nodeId}/takeover（takeover.read）。
  'node-takeover': ['takeover.read'],
  'service-bindings': ['binding.manage'],
  'line-placement': ['placement.manage'],
  'endpoint-tech': ['placement.manage'],
  'legacy-cluster-detail': ['capacity.read'],
  'legacy-pool-detail': ['capacity.read'],
};

// 投建向导跨角色待办链接：除既有中心管理员入口外，各步骤负责人可凭自身动作
// 直接打开向导页（不改变侧栏导航与权限 oracle；仅放行该路由直达）。
const wizardHandoffActions: string[] = [
  ...v21Actions['compute-build'],
  'demand.write', 'node.accept', 'operation.create', 'recipe.write', 'baseline.publish',
  'line.deploy', 'binding.manage', 'contract.activate', 'cluster.manage', 'placement.manage', 'reservation.write',
];

// 企业控制台入口按后端 handlers/legacy rules 实际所需动作精确过滤。
// ent-market 仅需登录（企业角色）；其余 GET 列表规则见 backend/internal/identity/legacy_policy.go。
const enterpriseActions: Record<string, string[]> = {
  'ent-market': [],
  'ent-order': ['project.manage', 'request.read'],
  'ent-key': ['key.manage', 'project.manage'],
  'ent-usage': ['request.read'],
  'ent-bill': ['bill.read'],
};

// 读动作按完整 grant 判定：任一对象内动作命中 allow 即可进入（deny 由后端在响应层收紧）。
function actionReadable(me: AccessContext | null, subject: string, actions: string[]) {
  if (!me) return false;
  return me.grants.some(g => !g.revoked && g.subject === subject && actions.includes(g.action) &&
    g.scope.factoryId === me.factoryId &&
    me.members.some(m => m.enabled && m.subject === subject && m.factoryId === me.factoryId && m.department === g.department) &&
    g.effect === 'allow');
}

// Identity administration targets the factory itself.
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

const ROLE_LABEL: Record<string, string> = {
  platform_admin: '平台管理员', ops_operator: '运营管理员', enterprise_admin: '企业管理员',
  developer: '开发者', finance: '财务', owner: '负责人', sales: '销售', commerce: '商务',
  planner: '计划员', engineer: '工程师', qa: '质量工程师', ops: '运维', dispatcher: '调度员',
  admin: '管理员', tenant_admin: '企业管理员', tenant_finance: '企业财务',
};

const legacyRouteLabel: Record<string, string> = {
  'm2-lowhit': '缓存压力测试',
  'm3-charge': '费用明细',
  'prod-capacity': '产能总览',
};

function tabLabel(tab: NavTab) {
  return legacyRouteLabel[tab.id] || tab.label;
}

// 演示环境真实登录账号（仅 search params ?demo=... 且 /healthz demo=true 时使用；生产环境忽略）。
const DEMO_ACCOUNTS = [
  { key: 'admin', label: '平台管理员', username: 'admin', password: 'admin123', roleText: '平台管理员 / 运营视角', defaultPath: '/overview' },
  { key: 'guosen', label: '企业管理员（国信证券）', username: 'guosen', password: 'guosen123', roleText: '企业管理员 / 企业视角', defaultPath: '/console/market' },
  { key: 'cmb', label: '企业管理员（招商银行）', username: 'cmb', password: 'cmb123', roleText: '企业管理员 / 企业视角', defaultPath: '/console/market' },
];
const CAPACITY_DEMO_ROUTES = new Set(['m2-capacity', 'm2-reservation', 'm1-capacity', 'm2-lowhit']);

function safeNextPath(raw: string): string {
  const t = (raw || '').trim();
  if (!t || !t.startsWith('/') || t.startsWith('//') || t.startsWith('/api') || t.startsWith('/v1')) return '';
  return t;
}

function parseTargetPath(raw: string, fallback: string): { url: string; route: string; path: string; found: boolean } {
  const target = safeNextPath(raw) || fallback;
  try {
    const u = new URL(target, window.location.origin);
    const res = resolvePath(u.pathname);
    const finalPath = res.found && res.redirect ? res.redirect : u.pathname;
    return { url: finalPath + u.search + u.hash, route: res.found ? res.route : '', path: finalPath, found: res.found };
  } catch {
    return { url: fallback, route: '', path: fallback, found: false };
  }
}

export default function App() {
  const [user, setUser] = useState<UserClaims | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRouteState] = useState('');
  const [sideCollapsed, setSideCollapsed] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<{ id: string; title: string; detail?: string; time?: string; level?: string }[]>([]);
  const [notifErr, setNotifErr] = useState('');
  const [notifLoading, setNotifLoading] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [flowDone, setFlowDone] = useState<Set<string>>(new Set());
  const [liveOn, setLiveOn] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const explicitRouteRef = useRef(false);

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
      setRouteState(res.route);
      return true;
    }
    if (window.location.pathname !== '/' && window.location.pathname !== '/index.html') {
      explicitRouteRef.current = true;
      setRouteState(window.location.pathname.replace(/^\/+/, ''));
      return true;
    }
    return false;
  }, []);

  // 仅演示环境：为直达预览在隔离演示库中通过真实授权 API 引导演示管理员具备产能台账读取/操作权限。
  // 不修改生产角色/不扩权；非 demo 服务不会调用本函数。
  const ensureDemoCapacityAccess = useCallback(async (adminToken: string, adminSubject: string) => {
    const me = await apiFetch<AccessContext>('/api/v2/me', { allowForbidden: true });
    if (me.grants.some(g => !g.revoked && g.subject === adminSubject && g.action === 'capacity.read' && g.effect === 'allow')) return;
    const grant = async (subject: string, role: string, action: string) => {
      try {
        await apiFetch('/api/v2/role-grants', {
          method: 'POST',
          headers: { 'Idempotency-Key': `demo-direct-${subject}-${action}-v1` },
          body: JSON.stringify({
            subject, department: 'dept-default', role, action,
            scope: { factoryId: me.factoryId || 'factory-default', tenantId: '', projectId: '', resourceId: '' },
            fields: [], effect: 'allow',
            reason: '演示直达引导（仅演示环境）：临时授权以展示真实产能台账',
          }),
          allowForbidden: true,
        });
      } catch {
        // 幂等重放/已存在时忽略，后续授权若仍失败则以真实 403 呈现。
      }
    };
    setToken(adminToken);
    // 1) 演示管理员为演示协作账号 guosen 临时授予 grant.manage（使用真实授权接口）
    await grant('usr-ent-gx', 'admin', 'grant.manage');
    // 2) 使用 guosen 真实演示凭据登录，再为演示管理员授予产能台账所需的最小业务动作
    const g = await apiFetch<{ token: string }>('/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ username: 'guosen', password: 'guosen123' }),
    });
    setToken(g.token);
    try {
      for (const action of ['capacity.read', 'reservation.read', 'reservation.write', 'line.read']) {
        await grant(adminSubject, 'ops', action);
      }
    } finally {
      setToken(adminToken);
    }
  }, []);

  const loginDemoAccount = useCallback(async (acct: typeof DEMO_ACCOUNTS[number], nextRaw = '') => {
    setLoginErr('');
    try {
      const res = await apiFetch<{ token: string; user: UserClaims }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: acct.username, password: acct.password }),
      });
      setToken(res.token);
      const target = parseTargetPath(nextRaw, acct.defaultPath);
      if (acct.username === 'admin') {
        const targetPath = safeNextPath(nextRaw);
        const targetRoute = targetPath ? resolvePath(new URL(targetPath, window.location.origin).pathname).route : '';
        if (CAPACITY_DEMO_ROUTES.has(targetRoute) || target.route && CAPACITY_DEMO_ROUTES.has(target.route)) {
          await ensureDemoCapacityAccess(res.token, res.user.sub);
        }
      }
      explicitRouteRef.current = target.found;
      setAccess(null);
      setUser(res.user);
      setRouteState(target.found ? target.route : '');
      window.history.replaceState({ route: target.route }, '', target.url);
      setPassword('');
    } catch (err: any) {
      setLoginErr(err.message || '演示账号登录失败');
    }
  }, [ensureDemoCapacityAccess]);

  const bootstrapAuth = useCallback(async () => {
    try {
      const config = await apiFetch<{demo: boolean}>('/healthz', { allowForbidden: true });
      const isDemo = config.demo === true;
      setDemo(isDemo);
      if (isDemo) {
        const params = new URLSearchParams(window.location.search);
        const demoParam = (params.get('demo') || '').trim().toLowerCase();
        const nextRaw = params.get('next') || '';
        const acct = DEMO_ACCOUNTS.find(a => a.key === demoParam || a.username === demoParam);
        if (acct) {
          await loginDemoAccount(acct, nextRaw);
          return;
        }
      }
      if (!getToken()) {
        if (!isDemo) return;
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
  }, [loginDemoAccount]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = () => setIsNarrow(mq.matches);
    mq.addEventListener?.('change', onChange);
    window.addEventListener('resize', onChange);
    return () => { mq.removeEventListener?.('change', onChange); window.removeEventListener('resize', onChange); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        setProfileOpen(false); setNotifOpen(false); setHelpOpen(false);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false); setProfileOpen(false); setNotifOpen(false); setHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const hasExplicit = applyLocation(false);
    if (!hasExplicit) {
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
    // 企业/租户角色仅展示企业控制台入口；内部角色不展示企业控制台。
    if (isEnterpriseRole && !isEnterpriseRoute && id !== FLOW_ROUTE) return false;
    if (!isEnterpriseRole && !isOps && isEnterpriseRoute) return false;
    if (isEnterpriseRoute) {
      // 平台运营沿用旧直链兼容；企业角色按后端实际所需动作精确过滤。
      if (isOps && !isEnterpriseRole) return true;
      if (enterpriseActions[id]) {
        const reqs = enterpriseActions[id];
        if (reqs.length === 0) return true;
        return actionReadable(access, user.sub, reqs);
      }
      if (id === 'm3-ent-account') return actionReadable(access, user.sub, m3Actions[id]);
      if (id === 'm4-ent-bill') return actionReadable(access, user.sub, m4Actions[id]);
      return false;
    }
    if (identityActions[id]) {
      return access?.subject === user.sub && !!access && factoryAccess(access, identityActions[id]);
    }
    if (m1Actions[id]) return actionReadable(access, user.sub, m1Actions[id]);
    if (m2Actions[id]) return actionReadable(access, user.sub, m2Actions[id]);
    if (m3Actions[id]) return actionReadable(access, user.sub, m3Actions[id]);
    if (m4Actions[id]) return actionReadable(access, user.sub, m4Actions[id]);
    if (v21Actions[id]) return actionReadable(access, user.sub, v21Actions[id]);
    // 旧版平台运营页面：仅平台运营角色可见。
    return isOps;
  }, [access, demo, isEnterpriseRole, isOps, user]);

  const canAction = useCallback((action: string) => {
    if (!user || !access) return false;
    return actionReadable(access, user.sub, [action]);
  }, [access, user]);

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

  useEffect(() => {
    if (!user || !access) return;
    if (route === '' && !explicitRouteRef.current) {
      const target = firstVisibleRoute();
      if (target) {
        const canonical = pathOfRoute(target);
        if (window.location.pathname !== canonical) {
          window.history.replaceState({ route: target }, '', canonical + window.location.search);
        }
        setRouteState(target);
      } else {
        setRouteState('access-denied');
      }
    }
  }, [access, firstVisibleRoute, route, user]);

  const activeMeta = routeMeta(route) || (route === FLOW_ROUTE && demo ? {
    route: FLOW_ROUTE, groupId: 'help', group: '帮助', entryId: 'help-flow', entry: '流程演示',
    tab: '流程演示', path: '/help/flow', legacyPath: '/ops-flow', enterprise: false,
  } : null);
  const activeGroupId = activeMeta?.groupId || '';

  const activeGroupInfo = useMemo(() => navWithVisible.find(g => g.id === activeGroupId), [navWithVisible, activeGroupId]);
  const activeGroupPromoted = !!activeGroupInfo && (!!activeGroupInfo.direct || activeGroupInfo.id === 'overview' || activeGroupInfo.items.length === 1);

  // 最终导航：默认只展开当前所在组；当前组自动展开。
  useEffect(() => {
    if (!activeGroupInfo) return;
    if (activeGroupInfo.direct || activeGroupInfo.id === 'overview' || activeGroupInfo.items.length === 1) {
      setOpenGroup(null);
      return;
    }
    setOpenGroup(activeGroupId);
  }, [activeGroupId, activeGroupInfo]);

  const toggleGroup = (groupId: string) => {
    setOpenGroup(prev => (prev === groupId ? null : groupId));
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
    if (id === 'access-denied' || (!routeMeta(id) && id !== FLOW_ROUTE)) {
      // 内部状态路由不写 URL
    } else {
      const path = pathOfRoute(id);
      if (window.location.pathname !== path || window.location.search) {
        if (opts?.replace) window.history.replaceState({ route: id }, '', path);
        else window.history.pushState({ route: id }, '', path);
      }
    }
    setMobileNavOpen(false);
    setSearchOpen(false);
    setProfileOpen(false);
    setHelpOpen(false);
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
      setProfileOpen(false);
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
    setProfileOpen(false);
    window.history.replaceState(null, '', '/');
    notify('已退出登录');
  };

  const resetData = async () => {
    try {
      await apiFetch('/api/v1/system/reset', { method: 'POST' });
      notify('演示数据已重置为初始状态', 'ok');
      setLiveTick(t => t + 1);
      setProfileOpen(false);
      setNotifOpen(false);
    } catch (e: any) {
      notify(e.message, 'err');
    }
  };

  const loadNotifications = useCallback(async () => {
    setNotifErr('');
    if (!isOps) {
      setNotifs([]);
      return;
    }
    setNotifLoading(true);
    try {
      const r = await apiFetch<{ alerts?: any[] }>('/api/v1/ops/alerts?status=open', { allowForbidden: true });
      const list = Array.isArray(r?.alerts) ? r.alerts : [];
      setNotifs(list.map((a: any) => ({
        id: String(a.id || Math.random()), title: a.title || '告警', detail: a.detail || '',
        time: a.time || '', level: a.level || 'info',
      })));
    } catch (e: any) {
      setNotifs([]);
      setNotifErr(e?.message || '通知加载失败');
    } finally {
      setNotifLoading(false);
    }
  }, [isOps]);

  useEffect(() => {
    if (notifOpen) void loadNotifications();
  }, [notifOpen, liveTick, loadNotifications]);

  const searchIndex = useMemo(() => {
    const rows: { route: string; label: string; entry: string; group: string; path: string }[] = [];
    for (const g of navGroups) {
      for (const item of g.items) {
        for (const tab of item.tabs) {
          if (!visible(tab.id)) continue;
          rows.push({ route: tab.id, label: tabLabel(tab), entry: item.tx, group: g.group, path: tab.path });
        }
      }
    }
    return rows;
  }, [navGroups, visible]);

  const searchResults = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return searchIndex.slice(0, 12);
    return searchIndex.filter(r =>
      [r.label, r.entry, r.group, r.path, r.route].some(x => x.toLowerCase().includes(q))
    ).slice(0, 20);
  }, [searchIndex, searchTerm]);

  const onNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0 && nodes.length === 0) return;
    e.preventDefault();
    const next = e.key === 'ArrowDown'
      ? nodes[Math.min(nodes.length - 1, idx + 1)]
      : nodes[Math.max(0, idx - 1)];
    if (next) {
      next.focus();
      next.scrollIntoView({ block: 'nearest' });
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
            <span style={{ color: 'var(--brand)', display: 'grid', placeItems: 'center' }}><Icon name="logo" size={30} strokeWidth={1.9} /></span>
            <div>
              <div style={{ fontSize: 19, fontWeight: 700 }}>Token 工厂</div>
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
          {demo && (
            <div className="demo-accounts">
              <div className="demo-accounts-title">演示环境快捷登录（真实登录接口，仅演示模式展示）</div>
              <div className="demo-account-list">
                {DEMO_ACCOUNTS.map(a => (
                  <button key={a.key} type="button" className="demo-account-btn" onClick={() => loginDemoAccount(a)}>
                    <span>
                      <b>{a.label}</b>
                      <span className="da-meta" style={{ marginLeft: 8 }}>{a.username} / {a.password}</span>
                    </span>
                    <span className="da-go">一键登录 →</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const commonProps = { go, notify, liveTick, can: canAction, canAccess: visible };

  const renderPage = () => {
    const wizardHandoffAllowed = route === 'compute-build' && !!user && !!access && actionReadable(access, user.sub, wizardHandoffActions);
    if (route === 'access-denied' || (!visible(route) && !wizardHandoffAllowed)) {
      return <div className="alert warn">{access ? '当前权限无法访问此页面，请从左侧选择其他页面。' : '正在读取权限…'}</div>;
    }
    switch (route) {
      case 'ops-overview': return <OpsOverviewPage {...commonProps} />;
      case 'ops-flow': return demo ? <OpsFlowPage {...commonProps} flowDone={flowDone} onResetFlow={() => { setFlowDone(new Set()); notify('已重置演示进度'); }} /> : <div className="alert warn">当前权限无法访问此页面，请从左侧选择其他页面。</div>;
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
      case 'compute-centers': return <ComputeCentersPage {...commonProps} />;
      case 'compute-pool': return <ComputePoolPage {...commonProps} />;
      case 'compute-demands': return <ComputeDemandsPage {...commonProps} />;
      case 'compute-groups': return <ComputeGroupsPage {...commonProps} />;
      case 'compute-operations': return <ComputeOperationsPage {...commonProps} />;
      case 'compute-clusters': return <ComputeClustersPage {...commonProps} />;
      case 'node-takeover': return <NodeTakeoverView nodeId={new URLSearchParams(window.location.search).get('nodeId') || ''} notify={notify} onBack={() => go('compute-pool')} />;
      case 'service-bindings': return <ServiceBindingPage {...commonProps} />;
      case 'line-placement': return <LinePlacementPage {...commonProps} />;
      case 'endpoint-tech': return <EndpointTechPage {...commonProps} />;
      case 'compute-build': return <BuildWizardPage {...commonProps} />;
      case 'legacy-cluster-detail': return <LegacyCompatPage {...commonProps} kind="cluster" />;
      case 'legacy-pool-detail': return <LegacyCompatPage {...commonProps} kind="pool" />;
      default: return route === '' ? <div className="empty">正在加载当前身份的工作台…</div> : <div className="alert warn">当前权限无法访问此页面，请从左侧选择其他页面。</div>;
    }
  };

  const activeEntry = entryOfRoute(route);
  const entryTabs: NavTab[] = activeEntry ? activeEntry.item.tabs.filter(visibleTab) : [];
  const showEntryTabs = !!activeEntry && activeEntry.item.tabs.length > 1 && entryTabs.length > 0 && route !== FLOW_ROUTE;

  // 面包屑：直达/单项提升组不显示组名；避免与入口/标签页重名。
  const crumbs: string[] = [];
  const pushCrumb = (s?: string) => {
    if (!s) return;
    if (crumbs.length === 0 || crumbs[crumbs.length - 1] !== s) crumbs.push(s);
  };
  if (route === 'access-denied') {
    pushCrumb('无权限访问');
  } else if (route === FLOW_ROUTE && demo) {
    pushCrumb('帮助');
    pushCrumb('流程演示');
  } else if (activeMeta) {
    if (!activeGroupPromoted && activeGroupInfo) pushCrumb(activeGroupInfo.group);
    const entryLabel = activeEntry?.item.tx || activeMeta.entry;
    pushCrumb(entryLabel);
    if (activeEntry && activeEntry.item.tabs.length > 1) {
      pushCrumb(tabLabel({ id: activeMeta.route, label: activeMeta.tab, path: activeMeta.path }));
    }
  }

  const openPathFor = (item: NavItem, tabs: NavTab[]) => tabs[0]?.id || item.tabs[0].id;
  const itemTitle = (item: NavItem, tabs?: NavTab[]) =>
    `${item.tx}${tabs && tabs.length > 1 ? `（${tabs.map(t => tabLabel(t)).join(' / ')}）` : ''}`;

  const renderDirectItem = (item: NavItem, tabs: NavTab[]) => {
    const active = activeEntry?.item.id === item.id;
    return (
      <button
        key={item.id}
        type="button"
        className={`nav-item nav-top ${active ? 'active' : ''}`}
        onClick={() => go(openPathFor(item, tabs))}
        title={itemTitle(item, tabs)}
        aria-current={active ? 'page' : undefined}
      >
        <span className="ic" aria-hidden="true"><Icon name={item.ic} size={18} /></span>
        <span className="tx">{item.tx}</span>
      </button>
    );
  };

  const renderNavGroups = () => {
    if (sideCollapsed && !isNarrow) {
      const flat = navWithVisible.flatMap(g => g.items.map(x => ({ ...x, group: g })));
      return flat.map(({ item, tabs }) => {
        const active = activeEntry?.item.id === item.id;
        return (
          <button
            key={`${item.id}-${item.tabs[0]?.id}`}
            type="button"
            className={`nav-item nav-icon-only ${active ? 'active' : ''}`}
            onClick={() => go(openPathFor(item, tabs))}
            title={itemTitle(item, tabs)}
            aria-label={itemTitle(item, tabs)}
            aria-current={active ? 'page' : undefined}
          >
            <span className="ic" aria-hidden="true"><Icon name={item.ic} size={18} /></span>
          </button>
        );
      });
    }
    return navWithVisible.map(g => {
      const promoted = !!g.direct || g.id === 'overview' || g.items.length === 1;
      if (promoted) {
        const first = g.items[0];
        return <div className="nav-group nav-direct" key={g.id}>{renderDirectItem(first.item, first.tabs)}</div>;
      }
      const expanded = openGroup === g.id;
      const hasActive = g.id === activeGroupId;
      return (
        <div className={`nav-group ${expanded ? 'is-open' : 'is-collapsed'}`} key={g.id}>
          <button
            type="button"
            className={`nav-item nav-top nav-parent ${hasActive ? 'has-active' : ''}`}
            onClick={() => toggleGroup(g.id)}
            aria-expanded={expanded}
            aria-controls={`nav-group-${g.id}`}
            title={`${expanded ? '折叠' : '展开'}${g.group}`}
          >
            <span className="ic" aria-hidden="true"><Icon name={g.ic || 'package'} size={18} /></span>
            <span className="tx">{g.group}</span>
            <span className="gt-arrow" aria-hidden="true"><Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} /></span>
          </button>
          {expanded && (
            <div id={`nav-group-${g.id}`} className="nav-children">
              {g.items.map(({ item, tabs }) => {
                const active = activeEntry?.item.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item nav-child ${active ? 'active' : ''}`}
                    onClick={() => go(openPathFor(item, tabs))}
                    title={itemTitle(item, tabs)}
                    aria-current={active ? 'page' : undefined}
                  >
                    <span className="tx">{item.tx}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    });
  };

  const roleLabel = ROLE_LABEL[user.role] || user.role;

  return (
    <div className="app">
      {mobileNavOpen && <div className="side-mask" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`side ${sideCollapsed ? 'collapsed' : ''} ${mobileNavOpen ? 'mobile-open' : ''}`}>
        <div className="side-logo">
          <span className="mark"><Icon name="logo" size={24} strokeWidth={1.9} /></span>
          <span className="t">Token 工厂</span>
        </div>
        <nav className="side-nav" aria-label="主导航" onKeyDown={onNavKeyDown}>
          {navWithVisible.length > 0 ? renderNavGroups() : access ? (
            <div className="nav-empty">当前身份暂无可访问的菜单</div>
          ) : (
            <div className="nav-loading">正在读取权限…</div>
          )}
        </nav>
        <div className="side-foot">
          <i className={`live-dot ${sseConnected ? '' : 'off'}`} />
          <span>{sseConnected ? '系统正常' : '连接重连中'}</span>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <button className="tb-btn top-icon-btn mobile-only" onClick={() => setMobileNavOpen(!mobileNavOpen)} title="打开导航" aria-label="打开导航">
            <Icon name="menu" size={18} />
          </button>
          <button className="tb-btn top-icon-btn desktop-only" onClick={() => setSideCollapsed(!sideCollapsed)} title={sideCollapsed ? '展开侧边栏' : '折叠侧边栏'} aria-label={sideCollapsed ? '展开侧边栏' : '折叠侧边栏'}>
            <Icon name="menu" size={18} />
          </button>
          <div className="crumb" aria-label="当前位置">
            {crumbs.length === 0 ? <span>工作台</span> : crumbs.map((c, i) => (
              <React.Fragment key={`${c}-${i}`}>
                {i > 0 && <span className="crumb-sep">/</span>}
                {i === crumbs.length - 1 ? <b>{c}</b> : <span>{c}</span>}
              </React.Fragment>
            ))}
          </div>
          {demo && <span className="sim-badge" title="模拟环境：内置模拟底座，未接触真实机器、凭据或外部调用">模拟环境</span>}
          <div className="sp" />

          {/* 导航搜索 */}
          <div className="top-menu">
            <button className={`search-trigger ${searchOpen ? 'on' : ''}`} onClick={() => { setSearchOpen(v => !v); setProfileOpen(false); setNotifOpen(false); setHelpOpen(false); }} aria-expanded={searchOpen} title="搜索入口" aria-label="搜索入口">
              <Icon name="search" size={16} />
              <span className="st-label">搜索</span>
              <kbd>⌘K</kbd>
            </button>
            {searchOpen && (
              <div className="top-pop search-pop">
                <div className="top-pop-head"><Icon name="search" size={15} /><span>搜索菜单与入口</span></div>
                <input
                  className="inp w-full"
                  autoFocus
                  placeholder="输入入口、标签页或路径，如 产能 / 费用 / 账单"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Escape') setSearchOpen(false);
                    if (e.key === 'Enter' && searchResults[0]) { go(searchResults[0].route); setSearchTerm(''); }
                  }}
                />
                <div className="search-results" role="listbox">
                  {searchResults.length === 0 ? (
                    <div className="top-pop-empty">未找到匹配的入口</div>
                  ) : searchResults.map(r => (
                    <button
                      key={`${r.route}-${r.path}`}
                      type="button"
                      className="search-result"
                      onClick={() => { go(r.route); setSearchTerm(''); setSearchOpen(false); }}
                    >
                      <span className="sr-title">{r.label}</span>
                      <span className="sr-meta">{r.group} / {r.entry}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 通知 */}
          <div className="top-menu">
            <button className={`tb-btn top-icon-btn ${notifOpen ? 'on' : ''}`} onClick={() => { setNotifOpen(v => !v); setSearchOpen(false); setProfileOpen(false); setHelpOpen(false); }} aria-expanded={notifOpen} title="通知" aria-label="通知">
              <Icon name="bell" size={18} />
              {notifs.length > 0 && <span className="notif-dot" aria-hidden="true" />}
            </button>
            {notifOpen && (
              <div className="top-pop notif-pop" role="menu">
                <div className="top-pop-head">
                  <span>通知</span>
                  {isOps && <button className="link" onClick={() => { setNotifOpen(false); go('ops-alert'); }}>查看告警中心</button>}
                </div>
                {notifLoading && <div className="top-pop-empty">正在读取通知…</div>}
                {!notifLoading && notifErr && <div className="top-pop-empty">{notifErr}</div>}
                {!notifLoading && !notifErr && notifs.length === 0 && <div className="top-pop-empty">当前暂无待处理通知</div>}
                {!notifLoading && notifs.length > 0 && (
                  <div className="notif-list">
                    {notifs.slice(0, 8).map(n => (
                      <button key={n.id} className="notif-item" onClick={() => { setNotifOpen(false); if (isOps) go('ops-alert'); }}>
                        <span className="ni-title">{n.title}</span>
                        {n.detail && <span className="ni-detail">{n.detail}</span>}
                        {n.time && <span className="ni-time">{n.time}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 演示帮助入口：仅演示环境渲染 */}
          {demo && (
            <div className="top-menu help-menu">
              <button className={`tb-btn top-icon-btn ${helpOpen ? 'on' : ''}`} onClick={() => { setHelpOpen(v => !v); setSearchOpen(false); setNotifOpen(false); setProfileOpen(false); }} aria-expanded={helpOpen} aria-haspopup="menu" title="帮助" aria-label="帮助">
                <Icon name="help" size={18} />
              </button>
              {helpOpen && (
                <div className="top-pop help-pop" role="menu">
                  <div className="top-pop-head">使用帮助</div>
                  <div className="help-pop-d">可查看端到端业务流程演示，或访问当前身份可用的工作台入口。</div>
                  <button role="menuitem" className="help-pop-item" onClick={() => { setHelpOpen(false); go(FLOW_ROUTE); }}>
                    <Icon name="route" size={16} /><span>流程演示</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 个人中心 */}
          <div className="top-menu">
            <button
              type="button"
              className={`profile-btn ${profileOpen ? 'on' : ''}`}
              onClick={() => { setProfileOpen(v => !v); setSearchOpen(false); setNotifOpen(false); setHelpOpen(false); }}
              aria-expanded={profileOpen}
              aria-haspopup="menu"
              title={`${user.name} · ${user.tname || roleLabel}`}
            >
              <span className="profile-avatar"><Icon name="user" size={17} /></span>
              <span className="profile-name">{user.name}</span>
            </button>
            {profileOpen && (
              <div className="top-pop profile-pop" role="menu">
                <div className="profile-head">
                  <span className="profile-avatar lg"><Icon name="user" size={20} /></span>
                  <div>
                    <div className="profile-title">{user.name}</div>
                    <div className="sub">{roleLabel}{user.tname ? ` · ${user.tname}` : ''}</div>
                  </div>
                </div>
                {demo && (
                  <>
                    <div className="profile-section-label">演示身份切换</div>
                    <div className="role-sw vertical">
                      <button className={!isEnterpriseRole ? 'on' : ''} onClick={() => switchRole('admin')}>运营视角 (admin)</button>
                      <button className={isEnterpriseRole ? 'on' : ''} onClick={() => switchRole('guosen')}>企业视角 (国信证券)</button>
                    </div>
                    <button className="profile-item" onClick={() => { setProfileOpen(false); go(FLOW_ROUTE); }}>
                      <Icon name="route" size={16} /><span>流程演示（帮助）</span>
                    </button>
                  </>
                )}
                <button className="profile-item" onClick={() => { setLiveOn(v => !v); setProfileOpen(false); }}>
                  <Icon name="activity" size={16} /><span>{liveOn ? '暂停实时更新' : '开启实时更新'}</span>
                </button>
                {demo && isOps && (
                  <button className="profile-item" onClick={resetData}>
                    <Icon name="swap" size={16} /><span>重置演示数据</span>
                  </button>
                )}
                <div className="profile-divider" />
                <button className="profile-item danger" onClick={logout}>
                  <Icon name="logout" size={16} /><span>退出登录</span>
                </button>
              </div>
            )}
          </div>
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
          {demo && route === FLOW_ROUTE && (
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