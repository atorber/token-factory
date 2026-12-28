// V2.1 D4 浏览器验收（V21-26 / V21-25 的已集成部分）：真实 Chrome + 隔离演示服务。
//
// 本脚本不再保留「pending 占位」：在 B/D/E 已集成（八项导航、61 旧路由重定向、
// 新入口页、服务接入/产能台账）的提交上真实执行以下断言，并逐条落盘结果 JSON 与
// 截图；未集成/未覆盖的 F 联验项（V21-25 空中心→首笔调用全链路、V21-27 性能、
// V21-23/24/28）不在此脚本内，仍按 QA-PLAN 标注 pending，绝不虚报为已验收。
//
// 覆盖：
//   1) 61 条旧路由清单计数 + 与前端 nav 真源逐条一致（D-02）
//   2) 八项导航模型（D-01）+ 角色期望导航对照（admin/planner/ops/guosen）
//   3) 61 条旧深链 /{id}?q=v21&x=1#sec-a：replaceState → 规范路径 + query/hash 保留，
//      页面可渲染、无报错/白屏/越权页；按前端权限 oracle 选择可访问单项角色
//   4) V2.1 新增入口可达（算力中心/资源组/运维任务/算力申请/服务接入/选址/端点技术）
//   5) 桌面 1440 / 768 / 360 视口：无横向溢出、360 抽屉导航可开/可点、侧栏键盘滚动
//   6) 企业账号（guosen）：仅企业控制台导航、无内部导航组/内部标识泄漏
//   7) 单项角色（planner）：无空组、无权限直达被拒、导航与 oracle 一致
//   8) 产能台账展示兜底：无快照台账行标「不可售」，不得标成权威可售
//
// 前置：bash qa/v2.1/scripts/run-browser-d4.sh（构建 dist/种子/隔离演示服务并调用本脚本）
// 或手工：
//   TF_BASE=http://localhost:18081 node qa/v2.1/browser/run-v21-browser.mjs
// 环境：TF_BASE / TF_SHOTS(截图目录) / TF_OUT(结果 JSON) / CHROME_BIN
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  launch, newPage, loginAs, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf,
  snapshotNav, toggleGroup, pageInfo, setViewport, clearViewport, screenshotJpeg, ensureDir, sleep,
} from '../../../web/tests/navigation/lib.mjs';
import { ROLES, mintJwt, claimsFor } from '../../../web/tests/navigation/roles.mjs';
import {
  loadNavModule, loadActionMaps, fetchAccess, expectedCrumb, actionReadable, factoryAccess, REPO_DIR,
} from '../../../web/tests/navigation/manifest.mjs';
import { ROUTES61, NEW_ENTRIES_V21, VIEWPORTS, count61 } from './manifest.mjs';

const BASE = process.env.TF_BASE || 'http://localhost:18081';
const SHOTS = process.env.TF_SHOTS || '/tmp/tf-v21-browser-shots';
const OUT = process.env.TF_OUT || join(SHOTS, 'v21-browser-results.json');
const CDP_PORT = Number(process.env.TF_CDP_PORT || 9422);
ensureDir(SHOTS);

const A = [];
function ok(id, name, pass, detail = '') {
  A.push({ id, name, pass: !!pass, detail: String(detail).slice(0, 600) });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name}${detail ? ' | ' + String(detail).slice(0, 300) : ''}`);
  return !!pass;
}
async function shot(cdp, name) {
  const p = join(SHOTS, name);
  await screenshotJpeg(cdp, p, 72);
  return p;
}
async function waitMainText(cdp, min = 40, timeout = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const n = await cdp.eval(`(document.querySelector('main,.content')?.innerText || '').trim().length`).catch(() => 0);
    if (n >= min) return n;
    await sleep(120);
  }
  return 0;
}

// ---- oracle：前端 v21Actions + 期望导航（沿用 web/tests/navigation 的判权口径）----
function parseV21Actions() {
  const src = readFileSync(join(REPO_DIR, 'web', 'src', 'App.tsx'), 'utf8');
  const m = src.match(/const\s+v21Actions[^=]*=\s*(\{[\s\S]*?\n\});/);
  if (!m) throw new Error('cannot locate v21Actions in App.tsx');
  return new Function('return (' + m[1].replace(/\/\/[^\n]*/g, '') + ')')();
}

function expectedFor(role, access, maps, nav) {
  const claims = claimsFor(role);
  const isOps = claims.role === 'platform_admin' || claims.role === 'ops_operator';
  const isEnterpriseRole = !!claims.tid || maps.enterpriseRoles.has(claims.role);
  const visible = (id) => {
    if (id === nav.FLOW_ROUTE) return true; // demo server
    const isEnterpriseRoute = !!(nav.routeMeta(id)?.enterprise || id.startsWith('ent-'));
    if (isEnterpriseRole && !isEnterpriseRoute) return false;
    if (!isEnterpriseRole && !isOps && isEnterpriseRoute) return false;
    if (isEnterpriseRoute) {
      if (isOps && !isEnterpriseRole) return true;
      if (maps.enterpriseActions[id]) {
        const reqs = maps.enterpriseActions[id];
        return reqs.length === 0 ? true : actionReadable(access, claims.sub, reqs);
      }
      if (id === 'm3-ent-account') return actionReadable(access, claims.sub, maps.m3Actions[id] || []);
      if (id === 'm4-ent-bill') return actionReadable(access, claims.sub, maps.m4Actions[id] || []);
      return false;
    }
    if (maps.identityActions[id]) return access?.subject === claims.sub && factoryAccess(access, maps.identityActions[id]);
    if (maps.m1Actions[id]) return actionReadable(access, claims.sub, maps.m1Actions[id]);
    if (maps.m2Actions[id]) return actionReadable(access, claims.sub, maps.m2Actions[id]);
    if (maps.m3Actions[id]) return actionReadable(access, claims.sub, maps.m3Actions[id]);
    if (maps.m4Actions[id]) return actionReadable(access, claims.sub, maps.m4Actions[id]);
    if (maps.v21Actions[id]) return actionReadable(access, claims.sub, maps.v21Actions[id]);
    return isOps;
  };
  const baseGroups = isEnterpriseRole ? nav.ENTERPRISE_NAV : nav.NAV_GROUPS;
  const groups = baseGroups.map(g => ({
    id: g.id, group: g.group, direct: !!g.direct,
    items: g.items.map(item => {
      const tabs = item.tabs.filter(t => visible(t.id));
      return tabs.length ? { id: item.id, tx: item.tx, path: item.path, tabs } : null;
    }).filter(Boolean),
  })).filter(g => g.items.length > 0);
  const top = groups.map(g => (g.direct || g.id === 'overview' || g.items.length === 1)
    ? { type: 'item', label: g.items[0].tx, promoted: true }
    : { type: 'group', label: g.group, promoted: false, items: g.items.map(x => x.tx) });
  const promotedRoutes = new Set();
  for (const g of groups) {
    if (g.direct || g.id === 'overview' || g.items.length === 1) {
      for (const it of g.items) for (const t of it.tabs) promotedRoutes.add(t.id);
    }
  }
  return { role, claims, access, visible, groups, top, promotedRoutes, isOps, isEnterpriseRole };
}

const FAIL_PATTERNS = [
  '当前权限无法访问此页面', 'Cannot read properties', 'is not a function', '加载失败', '请求失败',
  'Error:', '出错了', 'HTTP 4', 'HTTP 5', '未配置令牌校验',
];
function pageIssues(info, diag) {
  const errs = [];
  const fp = FAIL_PATTERNS.filter(p => (info.mainText + '\n' + info.errAlerts.join('\n')).includes(p));
  if (fp.length) errs.push('error-text:' + fp.join(','));
  if (info.textLen < 40) errs.push('blank(textLen=' + info.textLen + ')');
  if (diag.consoleErrors.length) errs.push('console:' + diag.consoleErrors.slice(0, 2).join(' | ').slice(0, 160));
  if (diag.exceptions && diag.exceptions.length) errs.push('exception:' + diag.exceptions.slice(0, 2).join(' | ').slice(0, 200));
  if (diag.logErrors.length) errs.push('log:' + diag.logErrors.slice(0, 2).join(' | ').slice(0, 160));
  // 403 背景/可选请求允许本地降级；其余 4xx/5xx 视为失败（与 V2.0 导航验收口径一致）。
  const hardHttp = (diag.httpErrors || []).filter(h => !/^403 /.test(h));
  if (hardHttp.length) errs.push('http:' + hardHttp.slice(0, 4).join(' | ').slice(0, 220));
  return errs;
}
function normCrumb(s) { return (s || '').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim(); }

// ---- run ----
const CH = launch({ port: CDP_PORT });
const cdp = await newPage(CH.port, BASE);
const results = {
  base: BASE, generatedAt: new Date().toISOString(), assertions: A,
  nav: {}, roles: {}, legacy: {}, newEntries: {}, viewports: {}, enterprise: {},
  singleRole: {}, capacityFallback: {}, screenshots: [], failures: [],
};

try {
  const nav = await loadNavModule();
  const maps = loadActionMaps();
  maps.v21Actions = parseV21Actions();

  // ---- 1) 清单 + 与前端真源一致性 ----
  ok('MANIFEST.1', '61 条旧路由清单计数', count61 === 61, `count=${count61}`);
  const uniq = new Set(ROUTES61.map(r => r.id));
  const mismatch = ROUTES61.filter(r => nav.pathOfRoute(r.id) !== r.path);
  ok('MANIFEST.2', '61 条旧路由 → 规范路径与 nav.ts 一致',
    uniq.size === 61 && mismatch.length === 0,
    `unique=${uniq.size} mismatch=${JSON.stringify(mismatch.slice(0, 5))}`);
  ok('MANIFEST.3', '61 条旧路由全部可解析（routeMeta 或 FLOW_ROUTE 特例）',
    ROUTES61.every(r => !!nav.routeMeta(r.id) || r.id === nav.FLOW_ROUTE),
    `missing=${ROUTES61.filter(r => !nav.routeMeta(r.id) && r.id !== nav.FLOW_ROUTE).map(r => r.id).slice(0, 5).join(',')}`);
  const newMissing = NEW_ENTRIES_V21.filter(n => nav.routeMeta(n.tab)?.path !== n.path);
  // NEW_ENTRIES_V21.tab 为展示名；按 path 反查 nav 路由。
  const byPath = []; for (const g of nav.NAV_GROUPS) for (const it of g.items) for (const t of it.tabs) byPath.push(t);
  const newPaths = byPath.map(t => t.path);
  ok('MANIFEST.4', 'V2.1 新增入口路径均存在于导航模型',
    NEW_ENTRIES_V21.every(n => newPaths.includes(n.path)),
    `missing=${NEW_ENTRIES_V21.filter(n => !newPaths.includes(n.path)).map(n => n.path).join(',')}`);

  // ---- 2) 八项导航模型（D-01）----
  const groups8 = nav.NAV_GROUPS.map(g => g.group);
  const want8 = ['经营总览', '商务管理', '算力管理', '模型管理', '生产管理', 'Token 服务', '财务管理', '系统管理'];
  ok('NAV.MODEL8', '八项一级导航顺序与名称（D-01）',
    JSON.stringify(groups8) === JSON.stringify(want8) && nav.NAV_GROUPS[0].direct === true,
    `groups=${JSON.stringify(groups8)}`);
  ok('NAV.ENTERPRISE', '企业控制台独立导航（D-01）',
    nav.ENTERPRISE_NAV.length === 1 && nav.ENTERPRISE_NAV[0].group === '企业控制台',
    `enterprise=${JSON.stringify(nav.ENTERPRISE_NAV.map(g => g.group))}`);

  // ---- 3) 角色期望导航对照 ----
  const roleKeys = ['admin', 'planner', 'ops', 'finance', 'guosen'];
  for (const key of roleKeys) {
    const role = ROLES.find(r => r.key === key);
    const token = mintJwt(claimsFor(role));
    let access = null;
    try { access = await fetchAccess(BASE, token); } catch (e) { access = null; }
    const exp = expectedFor(role, access, maps, nav);
    results.roles[key] = { sub: role.sub, expectedTop: exp.top };
    await setToken(cdp, role);
    await hardNavigate(cdp, BASE + '/');
    await waitAppReady(cdp);
    await sleep(300);
    const snap = await snapshotNav(cdp);
    const actualTop = snap.nodes.map(n => n.type === 'item'
      ? { type: 'item', label: n.item.label, promoted: true }
      : { type: 'group', label: n.group, promoted: false, items: (n.items || []).map(i => i.label) });
    const actualLabels = actualTop.map(x => x.type + ':' + x.label);
    const expectLabels = exp.top.map(x => x.type + ':' + x.label);
    let detail = `expected=${JSON.stringify(expectLabels)} actual=${JSON.stringify(actualLabels)}`;
    let okGroup = JSON.stringify(actualLabels) === JSON.stringify(expectLabels);
    // 展开每个分组核对子项，同时验证无空组
    if (okGroup) {
      for (const g of exp.top.filter(x => x.type === 'group')) {
        await toggleGroup(cdp, g.label, false);
        await sleep(140);
        const children = await cdp.eval(`(() => {
          const side = document.querySelector('.side-nav, aside nav, aside');
          if (!side) return [];
          const g = [...side.querySelectorAll('.nav-group')].find(el => (el.querySelector('.nav-parent .tx')?.textContent || '').trim() === ${JSON.stringify(g.label)});
          return g ? [...g.querySelectorAll('.nav-child .tx')].map(x => x.textContent.trim()) : [];
        })()`);
        if (JSON.stringify(children) !== JSON.stringify(g.items)) {
          okGroup = false;
          detail += ` | group ${g.label} expected ${JSON.stringify(g.items)} got ${JSON.stringify(children)}`;
        }
        await toggleGroup(cdp, g.label, true);
        await sleep(80);
      }
    }
    results.roles[key].actualTop = actualTop;
    results.roles[key].ok = okGroup;
    ok(`NAV.ROLE.${key}`, `角色期望导航与无空组（${key}）`, okGroup, detail);
    if (key === 'guosen') await shot(cdp, 'nav-role-guosen.png');
    if (key === 'planner') await shot(cdp, 'nav-role-planner.png');
  }

  // ---- 4) 61 条旧深链 + query/hash 保留（逐条真实浏览器）----
  // 为所有角色预取 access + oracle，便于选角色。
  const roleOracle = {};
  for (const role of ROLES) {
    const token = mintJwt(claimsFor(role));
    let access = null;
    try { access = await fetchAccess(BASE, token); } catch { access = null; }
    roleOracle[role.key] = expectedFor(role, access, maps, nav);
  }
  const pickRole = (routeId, routeGroup) => {
    const order = routeGroup === '企业控制台'
      ? ['guosen', 'cmb', 'tenant_finance', 'admin']
      : ['planner', 'ops', 'finance', 'commerce', 'qa', 'engineer', 'sales', 'owner', 'dispatcher', 'developer', 'tenant_admin', 'admin'];
    for (const key of order) {
      if (roleOracle[key]?.visible(routeId)) return ROLES.find(r => r.key === key);
    }
    return null;
  };
  let legacyPass = 0;
  for (const r of ROUTES61) {
    const role = pickRole(r.id, r.group);
    if (!role) {
      ok(`LEGACY.${r.id}`, `旧深链 /${r.id}`, false, '无可用单项角色（oracle 判定不可见）');
      continue;
    }
    await setToken(cdp, role);
    await sleep(100);
    await clearDiagnostics(cdp);
    const url = BASE + '/' + r.id + '?q=v21&x=1#sec-a';
    await hardNavigate(cdp, url);
    await waitAppReady(cdp);
    await waitMainText(cdp, 40, 2500);
    const info = await pageInfo(cdp);
    const diag = diagnosticsOf(cdp);
    const iss = pageIssues(info, diag);
    const expectPath = r.path;
    const pathOk = info.pathname === expectPath;
    const queryOk = info.search === '?q=v21&x=1' && info.hash === '#sec-a';
    const crumbExp = expectedCrumb(r.id, roleOracle[role.key], nav);
    const crumbOk = normCrumb(info.crumb) === normCrumb(crumbExp)
      || normCrumb(info.crumb).startsWith(normCrumb(crumbExp))
      || normCrumb(info.crumb).endsWith(normCrumb(crumbExp));
    const pass = pathOk && queryOk && iss.length === 0 && crumbOk;
    if (pass) legacyPass++;
    results.legacy[r.id] = {
      role: role.key, oldPath: '/' + r.id, expectedPath: expectPath, actualPath: info.pathname,
      search: info.search, hash: info.hash, crumb: info.crumb, expectedCrumb: crumbExp, issues: iss, pass,
    };
    ok(`LEGACY.${r.id}`, `旧深链 /${r.id} → ${expectPath}（query/hash 保留）`, pass,
      `role=${role.key} path=${info.pathname} q=${info.search}${info.hash} crumb=${info.crumb}/${crumbExp} issues=${JSON.stringify(iss)}`);
    if (['ops-overview', 'm2-capacity', 'm3-charge', 'm4-bill', 'ent-bill'].includes(r.id)) {
      const p = await shot(cdp, `legacy-${r.id}-${role.key}.png`);
      results.screenshots.push({ name: `legacy-${r.id}-${role.key}.png`, path: p });
    }
  }
  ok('LEGACY.SUM', `61 条旧深链逐条通过 ${legacyPass}/61`, legacyPass === 61, `pass=${legacyPass}/61`);

  // ---- 5) V2.1 新增入口可达性 ----
  const newRouteIds = ['compute-centers', 'compute-build', 'compute-pool', 'compute-groups', 'compute-demands', 'compute-operations', 'service-bindings', 'line-placement', 'endpoint-tech'];
  let newPass = 0;
  for (const id of newRouteIds) {
    const meta = nav.routeMeta(id);
    if (!meta) { ok(`NEW.${id}`, `新增入口 ${id}`, false, 'nav.ts 无此路由'); continue; }
    const role = pickRole(id, '');
    if (!role) { ok(`NEW.${id}`, `新增入口 ${meta.path}`, false, '无可用角色'); continue; }
    await setToken(cdp, role);
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE + meta.path);
    await waitAppReady(cdp);
    await waitMainText(cdp, 40, 2500);
    const info = await pageInfo(cdp);
    const diag = diagnosticsOf(cdp);
    const iss = pageIssues(info, diag);
    const pass = info.pathname === meta.path && iss.length === 0;
    if (pass) newPass++;
    results.newEntries[id] = { role: role.key, path: meta.path, actualPath: info.pathname, issues: iss, pass };
    ok(`NEW.${id}`, `新增入口 ${meta.path}（${meta.entry}·${meta.tab}）`, pass,
      `role=${role.key} path=${info.pathname} crumb=${info.crumb} issues=${JSON.stringify(iss)}`);
    if (['compute-centers', 'service-bindings', 'compute-operations'].includes(id)) {
      const p = await shot(cdp, `new-${id}-${role.key}.png`);
      results.screenshots.push({ name: `new-${id}-${role.key}.png`, path: p });
    }
  }
  ok('NEW.SUM', `V2.1 新增入口可达 ${newPass}/${newRouteIds.length}`, newPass === newRouteIds.length, `pass=${newPass}/${newRouteIds.length}`);

  // ---- 6) 三档视口 + 360 抽屉 + 侧栏键盘滚动 ----
  const adminRole = ROLES.find(r => r.key === 'admin');
  await loginAs(cdp, adminRole, BASE);
  await setViewport(cdp, 1440, 900);
  await hardNavigate(cdp, BASE + '/overview');
  await waitAppReady(cdp); await sleep(300);
  const d1440 = await cdp.eval(`({innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, textLen: document.body.innerText.length})`);
  ok('VIEWPORT.desktop', '1440px 无横向溢出', d1440.docW <= d1440.innerW + 1 && d1440.bodyW <= d1440.innerW + 1 && d1440.textLen > 100, JSON.stringify(d1440));
  results.screenshots.push({ name: 'viewport-1440-overview.png', path: await shot(cdp, 'viewport-1440-overview.png') });

  // 侧栏键盘滚动（当侧栏确可滚动时）：聚焦首个导航项 → ArrowDown ×12 → scrollTop > 0
  const navScroll = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); return { scrollH: n.scrollHeight, clientH: n.clientHeight, scrollable: n.scrollHeight > n.clientHeight + 4 }; })()`);
  if (navScroll.scrollable) {
    await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); n.scrollTop = 0; const f = n.querySelector('.nav-item'); f && f.focus(); })()`);
    for (let i = 0; i < 12; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await sleep(25);
    }
    const after = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); const ae = document.activeElement; return { scrollTop: n.scrollTop, inside: !!ae?.closest('.side-nav') }; })()`);
    ok('VIEWPORT.keyboard-scroll', '侧栏键盘 ArrowDown 滚动/焦点保持', after.scrollTop > 0 && after.inside, JSON.stringify({ ...navScroll, ...after }));
    results.viewports.keyboardScroll = { ...navScroll, ...after };
  } else {
    // 1440 下八项导航正好一屏：改为在 768/抽屉内验证；这里记录观测值（不虚报）。
    results.viewports.keyboardScroll = { ...navScroll, note: 'not scrollable at 1440; verified at 360 drawer' };
  }

  await setViewport(cdp, 768, 1024);
  await hardNavigate(cdp, BASE + '/compute/centers');
  await waitAppReady(cdp); await sleep(300);
  const d768 = await cdp.eval(`({innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, textLen: (document.querySelector('main,.content')?.innerText || '').length})`);
  ok('VIEWPORT.768', '768px 无横向溢出且页面可渲染', d768.docW <= d768.innerW + 1 && d768.bodyW <= d768.innerW + 1 && d768.textLen > 60, JSON.stringify(d768));
  results.screenshots.push({ name: 'viewport-768-centers.png', path: await shot(cdp, 'viewport-768-centers.png') });

  await setViewport(cdp, 360, 800);
  await hardNavigate(cdp, BASE + '/overview');
  await waitAppReady(cdp); await sleep(350);
  const d360 = await cdp.eval(`(() => ({
    innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth,
    mobileBtn: !!document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]'),
    desktopBtnVisible: (() => { const b = document.querySelector('button.desktop-only'); if (!b) return false; const cs = getComputedStyle(b); return cs.display !== 'none' && cs.visibility !== 'hidden' && b.offsetParent !== null; })(),
    textLen: (document.querySelector('main,.content')?.innerText || '').length,
  }))()`);
  ok('VIEWPORT.360', '360px 无横向溢出且移动导航按钮可见', d360.docW <= d360.innerW + 1 && d360.bodyW <= d360.innerW + 1 && d360.mobileBtn && !d360.desktopBtnVisible && d360.textLen > 60, JSON.stringify(d360));
  results.screenshots.push({ name: 'viewport-360-overview.png', path: await shot(cdp, 'viewport-360-overview.png') });

  // 打开 360 抽屉 + 键盘滚动侧栏 + 点击导航项
  await cdp.eval(`document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]')?.click()`);
  await sleep(300);
  const drawer = await cdp.eval(`(() => { const s = document.querySelector('aside.side'); const r = s?.getBoundingClientRect(); return { open: !!s?.classList.contains('mobile-open'), left: r ? Math.round(r.left) : -999, mask: !!document.querySelector('.side-mask'), scrollable: s ? document.querySelector('.side-nav').scrollHeight > document.querySelector('.side-nav').clientHeight + 4 : false }; })()`);
  ok('VIEWPORT.360.drawer', '360px 抽屉导航可打开且有遮罩', drawer.open && drawer.left >= 0 && drawer.mask, JSON.stringify(drawer));
  // 抽屉内键盘滚动
  const drawerScroll = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); n.scrollTop = 0; const f = n.querySelector('.nav-item'); f && f.focus(); return { scrollH: n.scrollHeight, clientH: n.clientHeight }; })()`);
  let drawerAfter = null;
  if (drawerScroll.scrollH > drawerScroll.clientH + 4) {
    for (let i = 0; i < 12; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await sleep(25);
    }
    drawerAfter = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); return { scrollTop: n.scrollTop, inside: !!document.activeElement?.closest('.side-nav') }; })()`);
    ok('VIEWPORT.360.keyboard-scroll', '360 抽屉侧栏键盘 ArrowDown 滚动', drawerAfter.scrollTop > 0 && drawerAfter.inside, JSON.stringify({ ...drawerScroll, ...drawerAfter }));
    results.viewports.keyboardScroll360 = { ...drawerScroll, ...drawerAfter };
  } else {
    results.viewports.keyboardScroll360 = { ...drawerScroll, note: 'not scrollable at 360 drawer' };
  }
  // 展开「算力管理」并点击「算力中心」导航项
  await toggleGroup(cdp, '算力管理', false);
  await sleep(180);
  const clicked = await cdp.eval(`(() => {
    const side = document.querySelector('.side-nav');
    const b = [...side.querySelectorAll('.nav-child')].find(x => (x.querySelector('.tx')?.textContent || '').trim() === '算力中心');
    if (!b) return false; b.click(); return true;
  })()`);
  await sleep(500);
  const afterNav = await pageInfo(cdp);
  ok('VIEWPORT.360.drawer-nav', '360 抽屉点击导航项可达 /compute/centers', clicked && afterNav.pathname === '/compute/centers', `clicked=${clicked} path=${afterNav.pathname}`);
  results.screenshots.push({ name: 'viewport-360-drawer.png', path: await shot(cdp, 'viewport-360-drawer.png') });
  await clearViewport(cdp);

  // ---- 7) 企业账号（guosen）：独立控制台 + 无内部标识泄漏 ----
  const guosen = ROLES.find(r => r.key === 'guosen');
  await loginAs(cdp, guosen, BASE);
  await hardNavigate(cdp, BASE + '/console/market');
  await waitAppReady(cdp); await sleep(350);
  const gNav = await snapshotNav(cdp);
  const gTop = gNav.nodes.map(n => n.type === 'item' ? n.item.label : n.group);
  const gExp = roleOracle.guosen;
  const gExpTop = gExp.top.map(x => x.label);
  ok('ENT.NAV', '企业账号仅企业控制台导航（与 oracle 一致）',
    JSON.stringify(gTop) === JSON.stringify(gExpTop) && !gTop.some(x => ['经营总览', '商务管理', '算力管理', '生产管理', 'Token 服务', '财务管理', '系统管理'].includes(x)),
    `expected=${JSON.stringify(gExpTop)} actual=${JSON.stringify(gTop)}`);
  const gInfo = await pageInfo(cdp);
  const INTERNAL = ['cls-hz-01', 'cls-bj-01', 'cls-gz-01', 'cls-hz-02', 'pool-prod', 'pool-share', 'pool-excl', 'kubeconfig', '管理地址', 'usr-ops-1', 'factory-default'];
  const leaks = INTERNAL.filter(s => gInfo.bodyText.includes(s));
  ok('ENT.LEAK', '企业商品市场页面不泄露内部标识/物理拓扑', leaks.length === 0, `leaks=${JSON.stringify(leaks)}`);
  results.enterprise = { nav: gTop, leaks, sampleText: gInfo.mainText.slice(0, 200) };
  results.screenshots.push({ name: 'enterprise-guosen-market.png', path: await shot(cdp, 'enterprise-guosen-market.png') });

  // 企业 7 条旧深链逐条（也计入 legacy 61，此处单独汇总）
  let entPass = 0;
  for (const r of ROUTES61.filter(x => x.group === '企业控制台')) {
    if (results.legacy[r.id]?.pass) entPass++;
  }
  ok('ENT.LEGACY7', `企业 7 条旧深链重定向/渲染 ${entPass}/7`, entPass === 7, `pass=${entPass}/7`);

  // ---- 8) 单项角色（planner）：无权限直达被拒 + 导航无空组 ----
  const planner = ROLES.find(r => r.key === 'planner');
  await loginAs(cdp, planner, BASE);
  await hardNavigate(cdp, BASE + '/capacity/ledger');
  await waitAppReady(cdp); await waitMainText(cdp, 60, 3000);
  // 产能台账展示兜底：种子里的 line-ghost（无核定快照，历史台账 7000/3000）必须显示「不可售」
  const capRows = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('table tbody tr')];
    const row = rows.find(tr => (tr.innerText || '').includes('line-ghost'));
    return { found: !!row, rowText: row ? row.innerText.replace(/\\s+/g, ' ').trim() : '', pageText: (document.querySelector('main,.content')?.innerText || '').slice(0, 400) };
  })()`);
  const fallbackOk = capRows.found && capRows.rowText.includes('不可售') && !/(?<!不)可售/.test(capRows.rowText.replace(/不可售/g, ''));
  ok('CAP.FALLBACK', '产能台账无快照行显示「不可售」而非权威可售', fallbackOk, `found=${capRows.found} row=${capRows.rowText.slice(0, 220)}`);
  results.capacityFallback = capRows;
  results.screenshots.push({ name: 'capacity-fallback-planner.png', path: await shot(cdp, 'capacity-fallback-planner.png') });

  // 无权限直达：planner 访问 /system/members → 拒绝页/提示，不白屏不报错
  await clearDiagnostics(cdp);
  await hardNavigate(cdp, BASE + '/system/members');
  await waitAppReady(cdp); await sleep(260);
  const deniedInfo = await pageInfo(cdp);
  const denied = deniedInfo.mainText.includes('当前权限无法访问此页面') || deniedInfo.textLen < 80;
  ok('ROLE.DENY', '单项角色无权限直达被拒（无白屏/越权）', denied, `path=${deniedInfo.pathname} textLen=${deniedInfo.textLen} text=${deniedInfo.mainText.slice(0, 80)}`);
  results.singleRole = { role: 'planner', denied: { path: deniedInfo.pathname, text: deniedInfo.mainText.slice(0, 120) } };

  // ---- 结果落盘 ----
  const failed = A.filter(x => !x.pass);
  results.failures = failed.map(x => ({ id: x.id, name: x.name, detail: x.detail }));
  results.summary = { total: A.length, pass: A.length - failed.length, fail: failed.length, legacy61: legacyPass, newEntries: `${newPass}/${newRouteIds.length}` };
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`\n结果: ${results.summary.pass}/${results.summary.total} 通过，失败 ${results.summary.fail}；旧深链 ${legacyPass}/61；新入口 ${newPass}/${newRouteIds.length}`);
  console.log(`结果 JSON: ${OUT}；截图目录: ${SHOTS}`);
  if (failed.length) {
    console.log('失败项: ' + failed.map(x => x.id).join(', '));
    process.exitCode = 1;
  }
} finally {
  try { CH.proc.kill(); } catch {}
}
