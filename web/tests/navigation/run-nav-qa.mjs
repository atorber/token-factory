// 导航与文案产品化整改 · 多角色真实浏览器验收驱动。
// 运行环境：隔离临时 DATA_DIR + 显式开发/演示模式的后端（见 docs/v2/acceptance/navigation/QA-report.md）。
// 只读访问，不改生产代码；截图写入 docs/v2/acceptance/navigation/screenshots。
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  launch, newPage, loginAs, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf,
  snapshotNav, toggleGroup, clickNavByLabel, clickEntry, clickTab, pageInfo, scanTextOf,
  screenshotJpeg, setViewport, clearViewport, ensureDir, scanCopy, sleep, BASE,
} from './lib.mjs';
import { ROLES, mintJwt, claimsFor } from './roles.mjs';
import { loadNavModule, loadActionMaps, fetchAccess, expectedNav, expectedTopLevel, expectedCrumb, SRC_DIR, REPO_DIR, staticCopyScan, fileLineHits, COPY_RULES_FOR_STATIC } from './manifest.mjs';

const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-results.json';
const CDP_PORT = Number(process.env.TF_CDP_PORT || 9411);
const DEMO = process.env.TF_DEMO !== '0';
const BASE_URL = process.env.TF_BASE || BASE;

const FIXED_GROUPS = ['经营总览', '商务管理', '算力与模型', '生产与产能', '生产调度', '财务管理', '系统管理'];
const ENTERPRISE_GROUP = '企业控制台';
const BASELINE_LEGACY_ROUTES = ['ops-overview', 'ops-flow', 'res-cluster', 'res-node', 'model-list', 'model-deploy', 'model-endpoint', 'model-eval', 'prod-realtime', 'prod-batch', 'prod-route', 'prod-capacity', 'goods-list', 'goods-price', 'goods-package', 'ent-market', 'ent-order', 'ent-key', 'ent-usage', 'ent-bill', 'ops-tenant', 'ops-alert', 'ops-audit', 'identity-factory', 'identity-departments', 'identity-members', 'identity-roles', 'identity-audit', 'm1-supply', 'm1-quality', 'm1-line', 'm1-capacity', 'm2-customer', 'm2-opportunity', 'm2-requirement', 'm2-quote', 'm2-price', 'm2-contract', 'm2-project', 'm2-plan', 'm2-lowhit', 'm2-capacity', 'm2-reservation', 'm3-trace', 'm3-batch', 'm3-policy', 'm3-replay', 'm3-price-publish', 'm3-discount', 'm3-package', 'm3-usage', 'm3-charge', 'm3-account', 'm3-reconcile', 'm3-export', 'm3-ent-account', 'm4-bill', 'm4-reconcile', 'm4-cost', 'm4-profit', 'm4-ent-bill'];

const KEY_BUTTONS = {
  'identity-departments': { roles: ['admin'], labels: ['创建'] },
  'identity-members': { roles: ['admin'], labels: ['添加'] },
  'identity-roles': { roles: ['admin'], labels: ['新增授权'] },
  'm1-supply': { roles: ['planner'], labels: ['提交需求'] },
  'm1-quality': { roles: ['engineer', 'qa'], labels: ['＋ 新建配方版本'] },
  'm1-line': { roles: ['ops'], labels: ['发起建设'] },
  'm2-customer': { roles: ['sales', 'commerce'], labels: ['创建'] },
  'm2-opportunity': { roles: ['sales', 'commerce'], labels: ['＋ 新建商机'] },
  'm2-requirement': { roles: ['sales', 'commerce', 'planner'], labels: ['保存需求'] },
  'm2-quote': { roles: ['sales', 'commerce'], labels: ['保存报价草稿'] },
  'm2-price': { roles: ['commerce'], labels: ['＋ 新建价格基础'] },
  'm2-contract': { roles: ['commerce', 'sales'], labels: ['＋ 新建合同'] },
  'm2-project': { roles: ['commerce'], labels: ['＋ 开通项目'] },
  'm2-plan': { roles: ['planner'], labels: ['＋ 新建计划'] },
  'm2-reservation': { roles: ['planner', 'ops'], labels: ['产能锁定'] },
  'm3-price-publish': { roles: ['commerce', 'dispatcher'], labels: ['定时发布'] },
  'm3-discount': { roles: ['sales'], labels: ['提交授权'] },
  'm3-package': { roles: ['finance', 'commerce', 'developer', 'tenant_admin'], labels: ['创建套餐'] },
  'm3-batch': { roles: ['developer', 'tenant_admin'], labels: ['提交'] },
  'm3-policy': { roles: ['dispatcher'], labels: ['发布新版本'] },
  'm3-account': { roles: ['finance'], labels: ['创建账户'] },
  'm4-cost': { roles: ['finance', 'ops'], labels: ['导入费用'] },
  'm4-profit': { roles: ['finance', 'owner', 'tenant_finance', 'ops'], labels: ['查询'] },
  'm4-bill': { roles: ['finance'], labels: ['查询'] },
  'm4-reconcile': { roles: ['finance', 'tenant_finance'], labels: ['查询'] },
  'm4-ent-bill': { roles: ['tenant_finance', 'finance', 'guosen', 'cmb'], labels: ['查询'] },
};

const SHOT_MAP = {
  admin: { 'ops-overview': 'key-admin-overview.jpg', 'identity-roles': 'key-admin-system-roles.jpg' },
  finance: { 'm3-charge': 'key-finance-fees.jpg', 'm4-bill': 'key-finance-bills.jpg', 'm4-cost': 'key-finance-cost.jpg', 'm4-profit': 'key-finance-profit.jpg' },
  owner: { 'm4-profit': 'key-owner-profit.jpg' },
  planner: { 'm2-lowhit': 'key-planner-cache-stress.jpg', 'm2-plan': 'key-planner-plan.jpg', 'm2-reservation': 'key-planner-locks.jpg' },
  ops: { 'm1-line': 'key-ops-line.jpg' },
  engineer: { 'm1-quality': 'key-engineer-quality.jpg' },
  qa: { 'm1-quality': 'key-qa-quality.jpg' },
  sales: { 'm2-quote': 'key-sales-quote.jpg', 'm3-discount': 'key-sales-discount.jpg' },
  commerce: { 'm2-project': 'key-commerce-projects.jpg' },
  dispatcher: { 'm3-policy': 'key-dispatcher-policy.jpg' },
  developer: { 'm3-batch': 'key-developer-batch.jpg' },
  tenant_admin: { 'm3-batch': 'key-tenant-admin-batch.jpg' },
  guosen: { 'ent-market': 'key-guosen-market.jpg' },
  cmb: { 'ent-market': 'key-cmb-market.jpg' },
  tenant_finance: { 'm4-ent-bill': 'key-tenant-finance-monthly-bill.jpg' },
};

const A = [];
function assert(id, group, pass, detail = '') {
  A.push({ id, group, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`.slice(0, 420));
  return !!pass;
}

const results = {
  base: BASE_URL, demo: DEMO, generatedAt: new Date().toISOString(),
  assertions: A, roles: {}, navModel: {}, oldRoutes: {}, deepLinks: {},
  copy: { dynamicHits: [], staticHits: [], allowedChecks: {} }, screenshots: [], fieldChecks: {},
  apiChecks: {}, failures: [], optional403: [],
};

async function shot(cdp, name, quality = 72) {
  if (!name || results.screenshots.some(s => s.name === name)) return;
  const p = join(SHOTS, name);
  await screenshotJpeg(cdp, p, quality);
  results.screenshots.push({ name, path: `docs/v2/acceptance/navigation/screenshots/${name}` });
}

function normCrumb(s) { return (s || '').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim(); }
function failPatterns(text) {
  return ['当前权限无法访问此页面', 'Cannot read properties', 'is not a function', '加载失败', '请求失败', 'Error:', '出错了', 'HTTP 4', 'HTTP 5', '未配置令牌校验']
    .filter(p => (text || '').includes(p));
}

function pageHealthy(info, diag) {
  const fp = failPatterns(info.mainText + '\n' + info.errAlerts.join('\n'));
  const issues = [];
  if (fp.length) issues.push('error-text:' + fp.join(','));
  if (info.textLen < 60) issues.push('blank(textLen=' + info.textLen + ')');
  if (diag.consoleErrors.length) issues.push('console:' + diag.consoleErrors.slice(0, 2).join(' | ').slice(0, 160));
  if (diag.exceptions && diag.exceptions.length) issues.push('exception:' + diag.exceptions.slice(0, 2).join(' | ').slice(0, 200));
  if (diag.logErrors.length) issues.push('log:' + diag.logErrors.slice(0, 2).join(' | ').slice(0, 120));
  // 403 可选/背景子请求允许本地降级（页面本身必须仍完整渲染且未进入无权限页）；其余 4xx/5xx 视为失败。
  const hardHttp = (diag.httpErrors || []).filter(h => !/^403 /.test(h));
  if (hardHttp.length) issues.push('http:' + hardHttp.slice(0, 3).join(' | ').slice(0, 180));
  return issues;
}

async function recordCopy(cdp, roleKey, routeId, label, dynamicMap) {
  const { text, attrs } = await scanTextOf(cdp);
  // 白名单：授权管理页展示真实 action 编码数据（鉴权必要标识）；API Key/在线生产接入文档保留 /v1/ 调用示例。
  const allowAction = ['identity-roles', 'identity-audit'].includes(routeId);
  const allowApiV1 = ['ent-key', 'prod-realtime'].includes(routeId);
  const hits = [...scanCopy(text), ...scanCopy(attrs)].filter(h => {
    if (h.rule === 'action' && allowAction) return false;
    if (h.rule === 'api' && allowApiV1 && !h.match.includes('/api/v2')) return false;
    return true;
  });
  if (!hits.length) return;
  for (const h of hits) {
    const key = `${h.rule}||${h.context.slice(0, 80)}`;
    if (!dynamicMap.has(key)) dynamicMap.set(key, { ...h, role: roleKey, route: routeId, label, count: 1 });
    else dynamicMap.get(key).count++;
  }
}

async function main() {
  ensureDir(SHOTS);
  const nav = await loadNavModule();
  const maps = loadActionMaps();

  // ---------- 1. 静态：导航元数据与旧/新路由盘点 ----------
  results.navModel = {
    groups: nav.NAV_GROUPS.map(g => ({ id: g.id, group: g.group, items: g.items.map(i => ({ id: i.id, tx: i.tx, path: i.path, tabs: i.tabs.map(t => ({ id: t.id, label: t.label, path: t.path })) })) })),
    enterpriseGroups: nav.ENTERPRISE_NAV.map(g => ({ id: g.id, group: g.group, items: g.items.map(i => ({ id: i.id, tx: i.tx, path: i.path, tabs: i.tabs.map(t => ({ id: t.id, label: t.label, path: t.path })) })) })),
    routes: nav.ROUTE_META,
    legacyRedirects: nav.LEGACY_ROUTE_REDIRECTS,
    flowPath: nav.FLOW_PATH,
  };
  assert('NAV-1', 'nav', JSON.stringify(nav.NAV_GROUPS.map(g => g.group)) === JSON.stringify(FIXED_GROUPS),
    '11 分组顺序: ' + nav.NAV_GROUPS.map(g => g.group).join(' > '));
  assert('NAV-2', 'nav', nav.ENTERPRISE_NAV.length === 1 && nav.ENTERPRISE_NAV[0].group === ENTERPRISE_GROUP,
    '企业控制台独立分组: ' + nav.ENTERPRISE_NAV.map(g => g.group).join(','));
  const allTabIds = nav.ROUTE_META.map(r => r.route);
  const missingLegacy = BASELINE_LEGACY_ROUTES.filter(id => !allTabIds.includes(id) && id !== nav.FLOW_ROUTE);
  assert('NAV-3', 'nav', missingLegacy.length === 0, '旧路由全部映射: 共 ' + BASELINE_LEGACY_ROUTES.length + '，缺失 ' + JSON.stringify(missingLegacy));
  const navLabelsText = [
    ...nav.NAV_GROUPS.flatMap(g => [g.group, ...g.items.flatMap(i => [i.tx, ...i.tabs.map(t => t.label)])]),
    ...nav.ENTERPRISE_NAV.flatMap(g => [g.group, ...g.items.flatMap(i => [i.tx, ...i.tabs.map(t => t.label)])]),
    ...nav.FLOW.flatMap(f => [f.short, f.name, f.desc]),
  ].join('\n');
  const navCopyHits = scanCopy(navLabelsText);
  assert('COPY-NAV-1', 'copy', navCopyHits.length === 0, 'nav.ts 菜单/标签/流程文案零命中: ' + JSON.stringify(navCopyHits.slice(0, 4)));
  assert('COPY-NAV-2', 'copy', navLabelsText.includes('费用明细') && navLabelsText.includes('缓存压力测试') && !navLabelsText.includes('费用行') && !navLabelsText.includes('低命中压力'),
    '导航使用 费用明细 / 缓存压力测试');

  // 静态源码扫描（注释/接口调用代码单独归类，界面文案候选单列）。
  const staticAll = [];
  for (const f of staticCopyScan()) {
    for (const rule of COPY_RULES_FOR_STATIC) {
      for (const h of fileLineHits(f, rule.re, rule.desc)) {
        const codeLike = /^\s*(\/\/|\*|\/\*)/.test(h.text) ||
          /(apiFetch|apiV2|usePagedList|writeRouted|m1Get|m1Write|m2Get|m2Write|m3Get|m3Write|m4Get|m4Write|import\s|export\s+(interface|type|function|const)|interface\s+\w+|type\s+\w+\s*=|className=)/.test(h.text) ||
          /\.(ts|tsx)/.test(h.file);
        staticAll.push({ ...h, rule: rule.id, desc: rule.desc, codeLike });
      }
    }
  }
  // 只保留可能的界面文案候选（含中文或 JSX 文本/字符串），去重后入库供人工/动态对照
  const staticUi = staticAll.filter(h => !h.codeLike && /[\u4e00-\u9fff]/.test(h.text));
  results.copy.staticHits = staticUi.map(h => ({ file: h.file.replace(REPO_DIR + '/', ''), line: h.line, rule: h.rule, match: h.match, text: h.text }));
  assert('COPY-SRC-1', 'copy', staticUi.filter(h => ['milestone', 'stage', 'batch', 'feeLine', 'lowHit', 'contract'].includes(h.rule)).length === 0,
    '静态界面文案候选命中: ' + staticUi.filter(h => ['milestone', 'stage', 'batch', 'feeLine', 'lowHit', 'contract'].includes(h.rule)).length + '（其余见报告分类）');

  // ---------- 2. 多角色浏览器验收 ----------
  let { proc, port } = launch({ port: CDP_PORT });
  const spareProcs = [];
  const dynamicCopy = new Map();
  try {
    let cdp = await newPage(port, BASE_URL);
    const restartBrowser = async () => {
      try { cdp.ws.close(); } catch {}
      try { proc.kill(); } catch {}
      await sleep(500);
      const np = CDP_PORT + 1 + spareProcs.length;
      const l = launch({ port: np });
      spareProcs.push(l.proc);
      proc = l.proc; port = np;
      cdp = await newPage(port, BASE_URL);
      await sleep(500);
    };
    await sleep(800);
    const roleAccess = {};
    for (const role of ROLES) {
      const claims = claimsFor(role);
      const token = mintJwt(claims);
      let access = null;
      try { access = await fetchAccess(BASE_URL, token); } catch (e) { access = null; }
      roleAccess[role.key] = access;
      const exp = expectedNav({ role, claims, access, maps, nav, demo: DEMO });
      const rec = {
        key: role.key, label: role.label, kind: role.kind, claims, isEnterpriseRole: exp.isEnterpriseRole, isOps: exp.isOps,
        expected: {
          groups: exp.groups.map(g => ({ group: g.group, items: g.items.map(x => ({ id: x.id, tx: x.tx, promoted: g.items.length === 1, tabs: x.tabs.map(t => ({ id: t.id, label: t.label, path: t.path })) })) })),
          rendered: exp.rendered.map(n => n.type === 'item' ? { type: 'item', tx: n.tx, group: n.group } : { type: 'group', group: n.group }),
          promotedRoutes: [...exp.promotedRoutes], activeGroup: exp.activeGroup,
          firstRoute: exp.firstRoute, visibleRoutes: exp.visibleTabs.map(v => v.tab.id),
        },
        pages: {}, home: {}, collapse: {}, tabsChecks: [], keyButtons: [],
      };
      results.roles[role.key] = rec;

      await clearDiagnostics(cdp);
      await loginAs(cdp, role, BASE_URL);
      await sleep(300);
      const homeDiag = diagnosticsOf(cdp);
      const homeInfo = await pageInfo(cdp);
      const homeNav = await snapshotNav(cdp);
      const homeIssues = pageHealthy(homeInfo, homeDiag);
      rec.home = { url: homeInfo.url, pathname: homeInfo.pathname, crumb: homeInfo.crumb, title: homeInfo.title, textLen: homeInfo.textLen, issues: homeIssues, alerts: homeInfo.errAlerts };
      const expHomePath = exp.firstRoute ? nav.pathOfRoute(exp.firstRoute) : '';
      if (role.key === 'admin') await shot(cdp, 'nav-admin-home.jpg');
      else await shot(cdp, `nav-${role.key}-home.jpg`);
      assert(`ROLE-${role.key}-HOME`, 'role', expHomePath && homeInfo.pathname === expHomePath && homeIssues.length === 0,
        `期望 ${expHomePath} (${exp.firstRoute})；实际 ${homeInfo.pathname}；issues=${JSON.stringify(homeIssues)}`);
      await recordCopy(cdp, role.key, exp.firstRoute, 'HOME', dynamicCopy);

      // 最终导航结构对照（顶层节点：多入口分组 + 单项提升直达项）
      const domTop = homeNav.nodes.map(n => n.type === 'group'
        ? { type: 'group', label: n.group }
        : { type: 'item', label: n.item.label, promoted: true });
      const expTop = expectedTopLevel(exp);
      assert(`ROLE-${role.key}-STRUCT`, 'nav-groups', JSON.stringify(domTop) === JSON.stringify(expTop),
        `期望 ${JSON.stringify(expTop)}；实际 ${JSON.stringify(domTop)}`);
      rec.topNodes = homeNav.nodes.map(n => n.type === 'group'
        ? { type: 'group', group: n.group, collapsed: n.collapsed, items: n.items.map(i => i.label) }
        : { type: 'item', item: n.item.label, promoted: true });
      rec.promoted = exp.rendered.filter(n => n.type === 'item').map(n => ({ tx: n.tx, group: n.group }));
      const domGroups = homeNav.groups.map(g => g.group);
      const expGroups = exp.groups.map(g => g.group);
      assert(`ROLE-${role.key}-GROUPS`, 'nav-groups', JSON.stringify(domGroups) === JSON.stringify(expGroups.filter(g => exp.groups.find(x => x.group === g).items.length > 1)),
        `分组节点=${JSON.stringify(domGroups)}（期望多入口组 ${JSON.stringify(expGroups.filter(g => exp.groups.find(x => x.group === g).items.length > 1))}；单项提升 ${JSON.stringify(rec.promoted)}）`);
      const allNavItems = homeNav.nodes.flatMap(n => n.type === 'group' ? n.items : [n.item]);
      const topIconHosts = homeNav.nodes.flatMap(n => n.type === 'group' ? (n.headerIcon ? [{ label: n.group, ...n.headerIcon }] : []) : [{ label: n.item.label, ...n.item }]);
      const badBadges = allNavItems.filter(it => it.badge && /M[0-5]|S0[1-8]|批次/.test(it.badge));
      assert(`ROLE-${role.key}-BADGES`, 'copy', badBadges.length === 0, '导航徽章: ' + JSON.stringify(allNavItems.filter(it => it.badge).map(it => it.label + ':' + it.badge)));
      // 图标：顶级行/直达项使用单色线性 SVG，无彩色 emoji；全部标签无 emoji。
      const emojiRe = /\p{Extended_Pictographic}/u;
      const nonSvgTop = topIconHosts.filter(it => !it.hasSvg);
      const emojiIcons = topIconHosts.filter(it => emojiRe.test(it.iconText || ''));
      const emojiLabels = allNavItems.filter(it => emojiRe.test(it.label || ''));
      const emojiAny = emojiRe.test(homeNav.raw || '');
      assert(`ROLE-${role.key}-ICONS`, 'visual', topIconHosts.length > 0 && nonSvgTop.length === 0 && emojiIcons.length === 0 && emojiLabels.length === 0 && !emojiAny,
        `topIcons=${topIconHosts.length} 非SVG=${JSON.stringify(nonSvgTop.map(i => i.label))} emoji图标=${JSON.stringify(emojiIcons.map(i => i.label))} emoji标签=${JSON.stringify(emojiLabels.map(i => i.label))} sidebarEmoji=${emojiAny}`);
      if (exp.isEnterpriseRole) {
        assert(`ROLE-${role.key}-TENANT-SEP`, 'tenant', homeNav.nodes.length > 0 && !domGroups.some(g => FIXED_GROUPS.includes(g)) && (domGroups.length === 0 || domGroups.every(g => g === ENTERPRISE_GROUP)),
          '企业角色仅显示独立企业控制台（可单项提升）: groups=' + JSON.stringify(domGroups) + ' direct=' + JSON.stringify(homeNav.directItems.map(i => i.label)));
      } else {
        const idxs = domGroups.map(g => FIXED_GROUPS.indexOf(g));
        const ordered = idxs.every((v, i) => v >= 0 && (i === 0 || v > idxs[i - 1]));
        assert(`ROLE-${role.key}-GROUP-ORDER`, 'nav-groups', ordered && !domGroups.includes(ENTERPRISE_GROUP),
          '分组顺序 ' + JSON.stringify(domGroups));
      }
      // 默认折叠：只展开当前组（其它组折叠）；若首页为单项直达项（无当前组）则所有多入口组折叠。
      const groupNodes = homeNav.nodes.filter(n => n.type === 'group');
      if (groupNodes.length) {
        const expandedNow = groupNodes.filter(n => !n.collapsed).map(n => n.group);
        const expectedExpanded = exp.activeGroup ? [exp.activeGroup] : [];
        assert(`ROLE-${role.key}-DEFAULT-COLLAPSE`, 'nav-groups', JSON.stringify(expandedNow) === JSON.stringify(expectedExpanded),
          `默认展开组=${JSON.stringify(expandedNow)}，期望=${JSON.stringify(expectedExpanded)}（当前组=${JSON.stringify(exp.activeGroup)}）`);
        rec.collapse.defaultExpanded = expandedNow;
        rec.collapse.expectedExpanded = expectedExpanded;
      }
      // 单项提升直达项校验：无组标题、无折叠箭头、无重复/组名面包屑
      for (const pn of rec.promoted) {
        const directNode = homeNav.nodes.find(n => n.type === 'item' && n.item.label === pn.tx);
        const directPath = nav.pathOfRoute(exp.groups.find(g => g.items.length === 1 && g.group === pn.group)?.items[0]?.tabs[0]?.id || '');
        // 截图保留单项角色证据
        if (['engineer', 'qa', 'planner'].includes(role.key)) await shot(cdp, `nav-promoted-${role.key}-home.jpg`);
        assert(`ROLE-${role.key}-PROMOTED-${pn.tx}`, 'nav-promotion', !!directNode && !homeNav.groups.some(g => g.group === pn.group) && directNode.item.visible,
          `单项直达 ${pn.tx}（组 ${pn.group}）present=${!!directNode} 无组标题=${!homeNav.groups.some(g => g.group === pn.group)}`);
      }

      // 折叠 / 展开 + 当前组自动展开
      const collapsible = await cdp.eval(`!!document.querySelector('.side-nav .nav-group [aria-expanded], .side-nav .nav-group .gt, .side-nav details summary')`);
      if (collapsible && groupNodes.length >= 1) {
        const g1 = groupNodes[0].group;
        await toggleGroup(cdp, g1, false); await sleep(120);
        const toggled = await toggleGroup(cdp, g1, true);
        await sleep(180);
        const navCollapsed = await snapshotNav(cdp);
        const g1s = navCollapsed.groups.find(g => g.group === g1);
        const collapsedOk = toggled && g1s && g1s.collapsed === true && !g1s.items.some(i => i.visible);
        await toggleGroup(cdp, g1, false);
        await sleep(180);
        const navExpanded = await snapshotNav(cdp);
        const g1e = navExpanded.groups.find(g => g.group === g1);
        const expandedOk = g1e && g1e.collapsed === false && g1e.items.some(i => i.visible);
        assert(`ROLE-${role.key}-COLLAPSE`, 'nav-groups', collapsedOk && expandedOk, `${g1} 折叠/展开 collapsed=${!!collapsedOk} expanded=${!!expandedOk}`);
        rec.collapse.basic = { collapsedOk, expandedOk };
        const groupedExp = exp.rendered.filter(n => n.type === 'group');
        const targetNode = groupedExp.find(n => n.group !== exp.activeGroup);
        if (targetNode) {
          await toggleGroup(cdp, targetNode.group, true);
          await sleep(140);
          const targetRoute = targetNode.items[0].tabs[targetNode.items[0].tabs.length - 1]?.id || targetNode.items[0].tabs[0].id;
          const targetPath = nav.pathOfRoute(targetRoute);
          await cdp.eval(`(() => { history.pushState({}, '', ${JSON.stringify(targetPath)}); dispatchEvent(new PopStateEvent('popstate')); })()`);
          await sleep(450);
          const navAuto = await snapshotNav(cdp);
          const g2a = navAuto.groups.find(g => g.group === targetNode.group);
          const activeAfter = await pageInfo(cdp);
          const autoExpanded = g2a && g2a.collapsed === false && g2a.items.some(i => i.visible);
          const expAutoCrumb = expectedCrumb(targetRoute, exp, nav);
          assert(`ROLE-${role.key}-AUTOEXPAND`, 'nav-groups', autoExpanded && normCrumb(activeAfter.crumb) === normCrumb(expAutoCrumb),
            `跳转 ${targetPath} 后 ${targetNode.group} 自动展开=${!!autoExpanded} crumb=${activeAfter.crumb}(期望 ${expAutoCrumb})`);
          rec.collapse.autoExpand = { targetRoute, targetPath, autoExpanded: !!autoExpanded, crumb: activeAfter.crumb };
          // 返回首页（SPA 路由，避免整页重载）
          await cdp.eval(`(() => { history.pushState({}, '', ${JSON.stringify(expHomePath)}); dispatchEvent(new PopStateEvent('popstate')); })()`);
          await sleep(350);
        } else if (groupedExp.length === 1) {
          // 仅一个多入口组：整页进入该组路由后应按当前组自动展开（刷新/深链语义）
          const targetNode2 = groupedExp[0];
          const targetRoute = targetNode2.items[0].tabs[targetNode2.items[0].tabs.length - 1]?.id || targetNode2.items[0].tabs[0].id;
          const targetPath = nav.pathOfRoute(targetRoute);
          await sleep(120); await clearDiagnostics(cdp);
          await hardNavigate(cdp, BASE_URL + targetPath);
          await waitAppReady(cdp); await sleep(400);
          const navAuto = await snapshotNav(cdp);
          const g2a = navAuto.groups.find(g => g.group === targetNode2.group);
          const activeAfter = await pageInfo(cdp);
          const autoExpanded = g2a && g2a.collapsed === false && g2a.items.some(i => i.visible);
          const expAutoCrumb = expectedCrumb(targetRoute, exp, nav);
          assert(`ROLE-${role.key}-AUTOEXPAND`, 'nav-groups', autoExpanded && normCrumb(activeAfter.crumb) === normCrumb(expAutoCrumb),
            `深链 ${targetPath} 当前组 ${targetNode2.group} 展开=${!!autoExpanded} crumb=${activeAfter.crumb}(期望 ${expAutoCrumb})`);
          rec.collapse.autoExpand = { targetRoute, targetPath, autoExpanded: !!autoExpanded, crumb: activeAfter.crumb };
          await hardNavigate(cdp, BASE_URL + expHomePath);
          await waitAppReady(cdp); await sleep(350);
        }
      } else {
        rec.collapse.none = true;
      }

      // 侧栏收起模式（仅 admin 截屏）
      {
        const pre = await cdp.eval(`(() => { const a = document.querySelector('aside, .side'); return a ? a.getBoundingClientRect().width : 0; })()`);
        const clicked = await cdp.eval(`(() => {
          const btns = [...document.querySelectorAll('header button, .top button, .tb-btn')];
          const b = btns.find(x => /折叠|收起/.test((x.title || '') + ' ' + (x.getAttribute('aria-label') || '') + ' ' + (x.textContent || ''))) || btns[0];
          if (!b) return false; window.__navCollapseBtn = b; b.click(); return true;
        })()`);
        await sleep(320);
        const after = await cdp.eval(`(() => { const a = document.querySelector('aside, .side'); const w = a ? a.getBoundingClientRect().width : 0; return { w, cls: a?.className || '', labelsVisible: [...document.querySelectorAll('.side-nav .nav-item .tx')].filter(e => { const cs = getComputedStyle(e); return cs.display !== 'none' && e.offsetParent !== null; }).length }; })()`);
        const collapsedOk = clicked && (after.w < pre * 0.7 || /collapsed/.test(after.cls));
        rec.collapse.sidebarCollapse = { preWidth: pre, afterWidth: after.w, cls: after.cls, collapsedOk };
        assert(`ROLE-${role.key}-SIDEBAR-COLLAPSE`, 'sidebar', collapsedOk, `收起模式 pre=${pre} after=${after.w} cls=${after.cls}`);
        if (role.key === 'admin') await shot(cdp, 'nav-sidebar-collapsed.jpg');
        await cdp.eval(`(() => { const b = window.__navCollapseBtn; if (b) b.click(); })()`);
        await sleep(320);
      }

      // 逐入口 / 逐标签页遍历（含单项提升直达项）
      for (const node of exp.rendered) {
        const entries = node.type === 'item'
          ? [{ id: node.id, tx: node.tx, tabs: node.tabs, groupName: node.group, promoted: true }]
          : node.items.map(it => ({ ...it, groupName: node.group, promoted: false }));
        if (node.type === 'group') {
          const snapPre = await snapshotNav(cdp);
          const gPre = snapPre.groups.find(x => x.group === node.group);
          if (gPre && gPre.collapsed) { await toggleGroup(cdp, node.group, false); await sleep(180); }
        }
        for (const item of entries) {
          await sleep(120);
          await clearDiagnostics(cdp);
          const clicked = await clickEntry(cdp, item.tx, node.group);
          await sleep(300);
          const diag = diagnosticsOf(cdp);
          const info = await pageInfo(cdp);
          const issues = pageHealthy(info, diag);
          const opt403 = (diag.httpErrors || []).filter(h => /^403 /.test(h));
          if (opt403.length) results.optional403.push({ role: role.key, route: item.tabs[0].id, uris: opt403 });
          const defaultTab = item.tabs[0];
          const expPath = nav.pathOfRoute(defaultTab.id);
          const expectedTabs = item.tabs.map(t => t.label);
          const actualTabs = info.tabs.map(t => t.label);
          const rawTabsCount = (nav.entryOfRoute(defaultTab.id)?.item.tabs.length) || 0;
          const tabBarExpected = rawTabsCount > 1;
          const tabOk = tabBarExpected || expectedTabs.length > 1 ? JSON.stringify(actualTabs) === JSON.stringify(expectedTabs) : actualTabs.length === 0;
          const expCrumb = expectedCrumb(defaultTab.id, exp, nav);
          const crumbOk = normCrumb(info.crumb) === normCrumb(expCrumb);
          const activeOk = info.activeNav.some(x => x.includes(item.tx));
          const urlOk = info.pathname === expPath;
          const ok = clicked && issues.length === 0 && tabOk && crumbOk && activeOk && urlOk;
          rec.pages[defaultTab.id] = { entry: item.tx, group: node.group, promoted: !!item.promoted, route: defaultTab.id, url: info.pathname, crumb: info.crumb, title: info.title, textLen: info.textLen, issues, clicked, urlOk, crumbOk, activeOk, tabOk, buttons: info.buttons.slice(0, 20) };
          assert(`PAGE-${role.key}-${item.tx}-${defaultTab.id}`, 'reachability', ok,
            `clicked=${clicked} promoted=${!!item.promoted} url=${info.pathname}(期望 ${expPath}) tab=${JSON.stringify(actualTabs)}(期望 ${expectedTabs}) crumb=${info.crumb}(期望 ${expCrumb}) active=${activeOk} issues=${JSON.stringify(issues)}`);
          await recordCopy(cdp, role.key, defaultTab.id, item.tx, dynamicCopy);
          const sname = SHOT_MAP[role.key]?.[defaultTab.id];
          if (sname) await shot(cdp, sname);
          if (item.promoted) {
            assert(`PROMOTED-PAGE-${role.key}-${item.tx}`, 'nav-promotion', crumbOk && !normCrumb(info.crumb).startsWith(normCrumb(node.group + '/')) || normCrumb(node.group) === normCrumb(item.tx),
              `单项提升入口 ${item.tx} crumb=${info.crumb}（不应重复组名 ${node.group}）`);
          }
          if (item.tabs.length > 1 && tabBarExpected) {
            for (let ti = 1; ti < item.tabs.length; ti++) {
              const tab = item.tabs[ti];
              await sleep(120);
              await clearDiagnostics(cdp);
              const tclicked = await clickTab(cdp, tab.label);
              await sleep(350);
              const tdiag = diagnosticsOf(cdp);
              const tinfo = await pageInfo(cdp);
              const tissue = pageHealthy(tinfo, tdiag);
              const tpath = nav.pathOfRoute(tab.id);
              const expTabCrumb = expectedCrumb(tab.id, exp, nav);
              const tcrumbOk = normCrumb(tinfo.crumb) === normCrumb(expTabCrumb);
              const tselOk = tinfo.tabs.some(t => t.selected && t.label === tab.label);
              const turlOk = tinfo.pathname === tpath;
              const tok = tclicked && tissue.length === 0 && tcrumbOk && tselOk && turlOk;
              rec.tabsChecks.push({ entry: item.tx, promoted: !!item.promoted, tab: tab.id, label: tab.label, url: tinfo.pathname, ok: tok, issues: tissue, crumb: tinfo.crumb });
              rec.pages[tab.id] = { entry: item.tx, group: node.group, promoted: !!item.promoted, route: tab.id, url: tinfo.pathname, crumb: tinfo.crumb, title: tinfo.title, textLen: tinfo.textLen, issues: tissue, clicked: tclicked, urlOk: turlOk, crumbOk: tcrumbOk, activeOk: tselOk, tabOk: true, buttons: tinfo.buttons.slice(0, 20) };
              assert(`TAB-${role.key}-${item.tx}-${tab.label}`, 'merged-tabs', tok,
                `clicked=${tclicked} url=${tinfo.pathname}(期望 ${tpath}) crumb=${tinfo.crumb}(期望 ${expTabCrumb}) selected=${tselOk} issues=${JSON.stringify(tissue)}`);
              await recordCopy(cdp, role.key, tab.id, `${item.tx}/${tab.label}`, dynamicCopy);
              const sname2 = SHOT_MAP[role.key]?.[tab.id];
              if (sname2) await shot(cdp, sname2);
              const kb = KEY_BUTTONS[tab.id];
              if (kb && kb.roles.includes(role.key)) {
                const missing = kb.labels.filter(l => !tinfo.buttons.some(b => b.includes(l)));
                rec.keyButtons.push({ route: tab.id, expected: kb.labels, missing, ok: missing.length === 0 });
                assert(`KEYBTN-${role.key}-${tab.id}`, 'key-actions', missing.length === 0,
                  `按钮 ${JSON.stringify(kb.labels)} 缺失=${JSON.stringify(missing)} 页面按钮=${JSON.stringify(tinfo.buttons.slice(0, 10))}`);
              }
            }
          } else if (item.tabs.length >= 1) {
            const kb = KEY_BUTTONS[defaultTab.id];
            if (kb && kb.roles.includes(role.key)) {
              const missing = kb.labels.filter(l => !info.buttons.some(b => b.includes(l)));
              rec.keyButtons.push({ route: defaultTab.id, expected: kb.labels, missing, ok: missing.length === 0 });
              assert(`KEYBTN-${role.key}-${defaultTab.id}`, 'key-actions', missing.length === 0,
                `按钮 ${JSON.stringify(kb.labels)} 缺失=${JSON.stringify(missing)} 页面按钮=${JSON.stringify(info.buttons.slice(0, 10))}`);
            }
          }
        }
      }
    }

    // ---------- 3. 深链 / 刷新（每个规范路径一次，选择可访问角色） ----------
    const routeRole = (routeId) => {
      const role = ROLES.find(r => results.roles[r.key]?.expected.visibleRoutes.includes(routeId));
      return role || null;
    };
    const uniquePaths = [...new Map(nav.ROUTE_META.map(m => [m.path, m])).values()];
    let deepIdx = 0;
    for (const meta of uniquePaths) {
      if (deepIdx > 0 && deepIdx % 4 === 0) await restartBrowser();
      deepIdx++;
      const role = routeRole(meta.route);
      if (!role) {
        results.deepLinks[meta.path] = { ok: false, reason: 'no seeded role can access' };
        assert(`DEEPLINK-${meta.path}`, 'deep-link', false, '无可用种子角色');
        continue;
      }
      await setToken(cdp, role);
      await sleep(160);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + meta.path);
      await waitAppReady(cdp); await sleep(650);
      const d1 = diagnosticsOf(cdp);
      const i1 = await pageInfo(cdp);
      const iss1 = pageHealthy(i1, { ...d1, httpErrors: d1.httpErrors });
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + meta.path);
      await waitAppReady(cdp); await sleep(650);
      const d2 = diagnosticsOf(cdp);
      const i2 = await pageInfo(cdp);
      const iss2 = pageHealthy(i2, d2);
      const ok = i1.pathname === meta.path && i2.pathname === meta.path && iss1.length === 0 && iss2.length === 0 && normCrumb(i1.crumb) === normCrumb(i2.crumb);
      results.deepLinks[meta.path] = { role: role.key, route: meta.route, ok, url: i1.pathname, urlAfterReload: i2.pathname, issuesDirect: iss1, issuesReload: iss2, crumb: i1.crumb };
      assert(`DEEPLINK-${meta.path}`, 'deep-link', ok, `role=${role.key} direct=${i1.pathname} reload=${i2.pathname} issues=${JSON.stringify([...iss1, ...iss2])}`);
    }

    // ---------- 4. 旧路由兼容（/{oldRouteId} 重定向到规范路径 + 参数 + 未知路径） ----------
    await restartBrowser();
    let oldIdx = 0;
    for (const oldId of BASELINE_LEGACY_ROUTES) {
      if (oldIdx > 0 && oldIdx % 4 === 0) await restartBrowser();
      oldIdx++;
      const isFlow = oldId === nav.FLOW_ROUTE;
      let role;
      if (isFlow) role = DEMO ? ROLES.find(r => r.key === 'admin') : ROLES.find(r => r.key === 'admin');
      else role = routeRole(oldId);
      if (!role) { results.oldRoutes[oldId] = { ok: false, reason: 'no role' }; continue; }
      await setToken(cdp, role);
      await sleep(160);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + '/' + oldId);
      await waitAppReady(cdp); await sleep(450);
      const diag = diagnosticsOf(cdp);
      const info = await pageInfo(cdp);
      const expectedPath = isFlow ? nav.FLOW_PATH : nav.pathOfRoute(oldId);
      const issues = pageHealthy(info, diag);
      let ok;
      if (isFlow && !DEMO) {
        ok = info.pathname === expectedPath && info.errAlerts.some(a => a.includes('当前权限无法访问')) || failPatterns(info.mainText).length > 0;
      } else {
        ok = info.pathname === expectedPath && issues.length === 0;
      }
      results.oldRoutes[oldId] = { role: role.key, oldPath: '/' + oldId, expectedPath, actualPath: info.pathname, ok, crumb: info.crumb, issues };
      assert(`LEGACY-${oldId}`, 'legacy-routes', ok, `role=${role.key} /${oldId} → ${info.pathname}(期望 ${expectedPath}) crumb=${info.crumb} issues=${JSON.stringify(issues)}`);
      if (oldId === 'm3-charge') await shot(cdp, 'legacy-m3-charge-fees.jpg');
      if (oldId === 'm2-lowhit') await shot(cdp, 'legacy-m2-lowhit-cache-stress.jpg');
    }
    // 旧路由参数保留（query + hash）
    {
      const role = routeRole('m3-charge') || ROLES[0];
      await setToken(cdp, role);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + '/m3-charge?foo=bar&x=1#trace');
      await waitAppReady(cdp); await sleep(240);
      const info = await pageInfo(cdp);
      const ok = info.pathname === nav.pathOfRoute('m3-charge') && info.search === '?foo=bar&x=1' && info.hash === '#trace';
      results.oldRoutes['__query_preserve__'] = { ok, url: info.url, expectedPath: nav.pathOfRoute('m3-charge'), search: info.search, hash: info.hash };
      assert('LEGACY-QUERY', 'legacy-routes', ok, `实际 ${info.pathname}${info.search}${info.hash}`);
    }
    // 未知路径不静默扩权
    {
      const role = ROLES.find(r => r.key === 'finance');
      await setToken(cdp, role);
      await hardNavigate(cdp, BASE_URL + '/no-such-page');
      await waitAppReady(cdp); await sleep(260);
      const info = await pageInfo(cdp);
      const denied = info.errAlerts.some(a => a.includes('当前权限无法访问')) || info.mainText.includes('当前权限无法访问') || info.textLen < 80;
      results.oldRoutes['__unknown__'] = { ok: denied, url: info.url, text: info.mainText.slice(0, 120) };
      assert('UNKNOWN-ROUTE', 'legacy-routes', denied, `未知路径显示无权限/无效: ${info.pathname} text=${info.mainText.slice(0, 80)}`);
    }
    // hash 形式旧路由（/ #/m3-charge）探测（记录观察，不作为旧路由兼容硬性判据）
    {
      const role = routeRole('m3-charge') || ROLES[0];
      await setToken(cdp, role);
      await hardNavigate(cdp, BASE_URL + '/#/m3-charge');
      await waitAppReady(cdp); await sleep(240);
      const info = await pageInfo(cdp);
      results.oldRoutes['__hash_form__'] = { url: info.url, pathname: info.pathname, hash: info.hash, route: info.crumb };
    }

    // ---------- 5. 无权限直达（页面隐藏 + 直达拒绝） ----------
    {
      const cases = [
        ['finance', '/system/members', 'identity-members'],
        ['guosen', '/dispatch/trace', 'm3-trace'],
        ['sales', '/profit/profit', 'm4-profit'],
        ['planner', '/settlement/bills', 'm4-bill'],
        ['developer', '/compute/cluster', 'res-cluster'],
      ];
      for (const [rk, path, route] of cases) {
        const role = ROLES.find(r => r.key === rk);
        await setToken(cdp, role);
        await clearDiagnostics(cdp);
        await hardNavigate(cdp, BASE_URL + path);
        await waitAppReady(cdp); await sleep(260);
        const info = await pageInfo(cdp);
        const denied = info.errAlerts.some(a => a.includes('当前权限无法访问')) || info.mainText.includes('当前权限无法访问');
        results.roles[rk].directDenied = { ...(results.roles[rk].directDenied || {}), [path]: denied };
        assert(`DENY-${rk}-${route}`, 'permission', denied, `直达 ${path} 被拒=${denied} text=${info.mainText.slice(0, 80)}`);
      }
    }

    // 企业控制台 m3 入口卡片跳转探测（企业角色点卡片应进入企业控制台内页面而非内部路由）
    {
      const guosen = ROLES.find(r => r.key === 'guosen');
      await setToken(cdp, guosen);
      await sleep(160); await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + '/console/account-usage');
      await waitAppReady(cdp); await sleep(400);
      const cardClicked = await cdp.eval(`(() => {
        const b = [...document.querySelectorAll('main button.card, .content button.card')][0];
        if (!b) return false; b.click(); return true;
      })()`);
      await sleep(450);
      const cardInfo = await pageInfo(cdp);
      const cardDenied = cardInfo.mainText.includes('当前权限无法访问此页面');
      results.oldRoutes['__enterprise_card__'] = { clicked: cardClicked, pathname: cardInfo.pathname, crumb: cardInfo.crumb, denied: cardDenied };
      assert('ENTERPRISE-CARD-1', 'tenant', cardClicked && !cardDenied,
        `guosen 企业账户/用量 卡片点击 → ${cardInfo.pathname} crumb=${cardInfo.crumb} denied=${cardDenied}`);
    }

    // ---------- 6. 帮助入口 / 流程演示（演示模式） ----------
    if (DEMO) {
      const admin = ROLES.find(r => r.key === 'admin');
      await setToken(cdp, admin); await hardNavigate(cdp, BASE_URL + '/'); await waitAppReady(cdp); await sleep(260);
      const navSnap = await snapshotNav(cdp);
      const navLabels = navSnap.groups.flatMap(g => g.items).map(i => i.label);
      assert('FLOW-1', 'help', !navLabels.some(l => l.includes('流程演示') || l.includes('闭环流程')),
        '主菜单无流程演示入口: ' + navLabels.filter(l => l.includes('流程') || l.includes('演示')).join(','));
      const helpClicked = await cdp.eval(`(() => {
        const b = [...document.querySelectorAll('header button, .top button')].find(x => /帮助/.test((x.title || '') + ' ' + (x.getAttribute('aria-label') || '') + ' ' + (x.textContent || '')));
        if (!b) return false; b.click(); return true;
      })()`);
      await sleep(300);
      const helpText = await cdp.eval(`document.querySelector('.help-pop')?.innerText || ''`);
      await shot(cdp, 'help-menu-demo.jpg');
      assert('FLOW-2', 'help', helpClicked && helpText.includes('流程演示'), '帮助菜单含流程演示: ' + helpText.replace(/\s+/g, ' ').slice(0, 100));
      const flowClicked = await cdp.eval(`(() => {
        const b = [...document.querySelectorAll('.help-pop button, .help-pop [role="menuitem"]')].find(x => (x.textContent || '').includes('流程演示'));
        if (!b) return false; b.click(); return true;
      })()`);
      await waitAppReady(cdp); await sleep(300);
      const flowInfo = await pageInfo(cdp);
      await shot(cdp, 'help-flow-demo.jpg');
      const flowDiag = diagnosticsOf(cdp);
      const flowHits = scanCopy(flowInfo.bodyText);
      assert('FLOW-3', 'help', flowClicked && flowInfo.pathname === nav.FLOW_PATH && pageHealthy(flowInfo, flowDiag).length === 0,
        `流程演示 path=${flowInfo.pathname} title=${flowInfo.title} issues=${JSON.stringify(pageHealthy(flowInfo, flowDiag))}`);
      assert('FLOW-4', 'copy', flowHits.length === 0, '流程演示页文案命中: ' + JSON.stringify(flowHits.slice(0, 5)));
      await recordCopy(cdp, 'admin', 'ops-flow', '流程演示', dynamicCopy);
      // 流程演示步骤可达（平台角色）
      const stepOk = await cdp.eval(`(() => {
        const b = [...document.querySelectorAll('main .card, .content .card')].find(x => x.style && x.style.cursor === 'pointer' && ((x.textContent || '').includes('算力资源接入') || (x.textContent || '').includes('算力接入')));
        if (!b) return false; b.click(); return true;
      })()`);
      await sleep(300);
      const stepInfo = await pageInfo(cdp);
      assert('FLOW-5', 'help', stepOk && stepInfo.pathname === '/compute/cluster' && !stepInfo.mainText.includes('当前权限无法访问'),
        `步骤跳转 ${stepInfo.pathname} crumb=${stepInfo.crumb}`);
    }

    // ---------- 7. 字段边界（UI 金额默认隐藏 / 勾选后显示） ----------
    {
      const finance = ROLES.find(r => r.key === 'finance');
      await setToken(cdp, finance);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m3-account'));
      await waitAppReady(cdp); await sleep(260);
      const before = await pageInfo(cdp);
      const hiddenBefore = before.mainText.includes('已隐藏');
      const hiddenCount = (before.mainText.match(/已隐藏/g) || []).length;
      const switchCount = await cdp.eval(`document.querySelectorAll('main.content input[type=checkbox], .content input[type=checkbox]').length`);
      results.fieldChecks.account = { hiddenBefore, hiddenCount, switchCount };
      assert('FIELD-1', 'field-boundary', hiddenBefore && hiddenCount > 0,
        `finance 账户页受限字段默认隐藏=${hiddenBefore}（${hiddenCount} 处；页面金额显隐开关=${switchCount}，既有实现无开关；利润页开关见 FIELD-2）`);
      // 利润页 KPI 金额默认隐藏，勾选后显示
      await setToken(cdp, finance);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m4-profit'));
      await waitAppReady(cdp); await sleep(500);
      const quoteBefore = await pageInfo(cdp);
      const qHidden = quoteBefore.mainText.includes('已隐藏');
      const qChecked = await cdp.eval(`(() => {
        const cb = [...document.querySelectorAll('main input[type=checkbox], .content input[type=checkbox]')][0];
        if (!cb) return false; cb.click(); return true;
      })()`);
      await sleep(300);
      const quoteAfter = await pageInfo(cdp);
      results.fieldChecks.profit = { hiddenBefore: qHidden, checked: qChecked, hiddenCountBefore: (quoteBefore.mainText.match(/已隐藏/g) || []).length, hiddenCountAfter: (quoteAfter.mainText.match(/已隐藏/g) || []).length };
      assert('FIELD-2', 'field-boundary', qHidden && qChecked && (quoteAfter.mainText.match(/已隐藏/g) || []).length < (quoteBefore.mainText.match(/已隐藏/g) || []).length,
        `finance 利润页金额默认隐藏=${qHidden}，勾选后剩余隐藏=${results.fieldChecks.profit.hiddenCountAfter}`);
    }

    // ---------- 8. API 权限边界（保持既有 grants 行为） ----------
    {
      const tok = (rk) => mintJwt(claimsFor(ROLES.find(r => r.key === rk)));
      const call = async (rk, method, path, body) => {
        const r = await fetch(BASE_URL + path, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok(rk) },
          body: body ? JSON.stringify(body) : undefined,
        });
        let j = null; try { j = await r.json(); } catch {}
        return { status: r.status, body: j };
      };
      const cases = [
        ['API-guosen-factories-403', await call('guosen', 'GET', '/api/v2/factories'), 403],
        ['API-finance-bills-200', await call('finance', 'GET', '/api/v2/bills'), 200],
        ['API-tf-bills-200', await call('tenant_finance', 'GET', '/api/v2/bills'), 200],
        ['API-guosen-bills-200', await call('guosen', 'GET', '/api/v2/bills'), 200],
        ['API-cmb-bills-200', await call('cmb', 'GET', '/api/v2/bills'), 200],
        ['API-guosen-close-403', await call('guosen', 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: 'QA 越权校验' }), 403],
        ['API-tf-close-403', await call('tenant_finance', 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: 'QA 越权校验' }), 403],
        ['API-admin-close-403', await call('admin', 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: 'QA 越权校验' }), 403],
        ['API-sales-profits-403', await call('sales', 'GET', '/api/v2/profits?period=2026-01'), 403],
        ['API-planner-costs-403', await call('planner', 'GET', '/api/v2/costs'), 403],
        ['API-guosen-keys-200', await call('guosen', 'GET', '/api/v1/enterprise/keys'), 200],
        ['API-developer-keys-403', await call('developer', 'GET', '/api/v1/enterprise/keys'), 403],
        ['API-tenant-admin-usage-403', await call('tenant_admin', 'GET', '/api/v1/enterprise/usage'), 403],
      ];
      for (const [name, r, expect] of cases) {
        const ok = expect === null ? true : r.status === expect;
        results.apiChecks[name] = { status: r.status, expect, body: JSON.stringify(r.body).slice(0, 200) };
        assert(name, 'permission', ok, `status=${r.status}${expect ? '(期望 ' + expect + ')' : ''} body=${JSON.stringify(r.body).slice(0, 100)}`);
      }
    }

    // ---------- 9. 页面/导航文案动态审计汇总 ----------
    results.copy.dynamicHits = [...dynamicCopy.values()].sort((a, b) => a.rule.localeCompare(b.rule) || b.count - a.count);
    assert('COPY-DYN-1', 'copy', results.copy.dynamicHits.length === 0,
      '动态渲染文案命中 ' + results.copy.dynamicHits.length + ' 组: ' + JSON.stringify(results.copy.dynamicHits.slice(0, 6)));
    // 允许保留的业务词（真实算力交付批次 / 批量任务 / 模拟数据标识）
    let allText = '';
    for (const v of Object.values(results.roles)) for (const p of Object.values(v.pages || {})) allText += '\n' + (p.entry || '');
    // 通过重新访问关键页收集实际文本
    const rolePlanner = ROLES.find(r => r.key === 'planner');
    await setToken(cdp, rolePlanner);
    await sleep(160); await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m1-supply'));
    await waitAppReady(cdp); await sleep(300);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('main .tabs button, .content .tabs button')].find(x => /交付与费用/.test(x.textContent || '')); b?.click(); })()`);
    await sleep(300);
    const supplyText = (await pageInfo(cdp)).bodyText;
    results.copy.allowedChecks = { supplyHasDeliveryBatch: supplyText.includes('交付批次'), supplyHasMockMark: /模拟|试租|演示/.test(supplyText) };
    await setToken(cdp, ROLES.find(r => r.key === 'ops'));
    await sleep(160); await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m3-batch'));
    await waitAppReady(cdp); await sleep(300);
    const batchText = (await pageInfo(cdp)).bodyText;
    results.copy.allowedChecks.batchTaskKept = batchText.includes('批量任务');
    assert('COPY-KEEP-1', 'copy', results.copy.allowedChecks.supplyHasDeliveryBatch && results.copy.allowedChecks.batchTaskKept,
      '保留真实业务词: ' + JSON.stringify(results.copy.allowedChecks));

    // 补充截图：合并入口与租户控制台
    const snapRole = async (rk, routeId, name, tabLabel = null) => {
      const role = ROLES.find(r => r.key === rk);
      await setToken(cdp, role);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute(routeId));
      await waitAppReady(cdp); await sleep(300);
      if (tabLabel) { await clickTab(cdp, tabLabel); await sleep(300); }
      await shot(cdp, name);
    };
    if (DEMO) {
      await setToken(cdp, ROLES.find(r => r.key === 'admin'));
      await hardNavigate(cdp, BASE_URL + '/overview'); await waitAppReady(cdp); await sleep(260);
      await setViewport(cdp, 1440, 1750);
      await shot(cdp, 'nav-admin-groups-tall.jpg');
      await clearViewport(cdp);
    }
    await snapRole('admin', 'm2-customer', 'merged-crm-tabs.jpg');
    await snapRole('admin', 'm3-price-publish', 'merged-pricing-tabs.jpg');
    await snapRole('admin', 'm3-usage', 'merged-settlement-usage-tabs.jpg');
    await snapRole('admin', 'm4-bill', 'merged-settlement-bills-tabs.jpg');
    await snapRole('admin', 'identity-audit', 'merged-system-audit-tabs.jpg');
    await snapRole('admin', 'prod-route', 'merged-dispatch-routing-tabs.jpg');
    await snapRole('admin', 'm2-capacity', 'merged-capacity-tabs.jpg');
    await snapRole('guosen', 'm3-ent-account', 'tenant-console-usage-tabs.jpg');
    await snapRole('tenant_finance', 'm4-ent-bill', 'tenant-console-monthly-bill.jpg');

    cdp.ws.close();
  } finally {
    try { proc.kill(); } catch {}
    for (const p of spareProcs) { try { p.kill(); } catch {} }
  }

  results.summary = {
    total: A.length,
    passed: A.filter(a => a.pass).length,
    failed: A.filter(a => !a.pass).length,
    failures: A.filter(a => !a.pass).map(a => ({ id: a.id, group: a.group, detail: a.detail })),
  };
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`SUMMARY total=${results.summary.total} passed=${results.summary.passed} failed=${results.summary.failed} shots=${results.screenshots.length} out=${OUT}`);
}

main().catch((e) => { console.error(e); process.exit(1); });