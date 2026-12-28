// V2.1 浏览器页面走查（真实 headless Chrome，隔离数据）。
//
// 覆盖（D4：页面点击 + HTTP 调用）：
//   1) 八项导航（8 个业务分组）渲染；
//   2) 61 条旧深链 → 规范路径重定向并保留 ?query / #hash（D-02）＋ 5 个 V2.1 新入口可达；
//   3) 1440 / 768 / 360 三档视口（无页面级横向溢出、侧栏收起/抽屉可用）；
//   4) B 算力中心/算力池/算力申请/投建向导前两步；
//   5) D 服务接入/产线选址/端点技术视图（含模拟环境标识）；
//   6) E 产能台账：C/L/S/gap 四组 KPI（输入/输出双维）、逐窗双维表格、搜索空态降级、
//      模拟标识（核对）、权限过滤（只读角色无锁定按钮、无权限页）；
//   7) 权限过滤：无授权角色访问受限页面 → 无权限页。
//
// 前置：隔离服务器（可由 qa/v2.1/scripts/run-browser.sh 启动，预置 M1 产线/快照夹具，
// 指向 web/dist 与 /tmp 数据目录；不接真实机器/SSH/kubeconfig/凭据）。
// 用法：TF_BASE=... V21_JWT_SECRET=... V21_ADMIN_PASS=... node qa/v2.1/browser/run-v21-pages.mjs
import { launch, newTab, sleep, BASE } from '../../../web/tests/browser/cdp.mjs';
import { ROUTES61, NEW_ENTRIES_V21, VIEWPORTS, count61 } from './manifest.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const SECRET = process.env.V21_JWT_SECRET || 'qa-v21-isolated-jwt-secret-0123456789abcdef';
const ADMIN_PASS = process.env.V21_ADMIN_PASS || 'bootstrap-pass-123456';
const SHOTS = resolve(process.env.TF_SHOTS || join(ROOT, 'qa/v2.1/evidence/browser/shots'));
const EVIDENCE = resolve(process.env.V21_EVIDENCE || join(ROOT, 'qa/v2.1/evidence/browser/browser-pages.json'));
const CHROME_PORT = Number(process.env.TF_CHROME_PORT || (9333 + (process.pid % 400)));
mkdirSync(SHOTS, { recursive: true });

const R = [];
const failures = [];
const skips = [];
const evidence = { shots: [], pages: {}, seeds: {} };
function ok(id, name, pass, detail = '') {
  R.push({ id, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name}${detail ? ' | ' + detail : ''}`);
  if (!pass) failures.push({ id, name, detail });
}

const b64u = (s) => Buffer.from(s).toString('base64url');
function mint(sub, role) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64u(JSON.stringify({ sub, usr: sub, name: sub, role, avatar: '', iat: now, exp: now + 3600 }));
  return h + '.' + p + '.' + createHmac('sha256', SECRET).update(h + '.' + p).digest('base64url');
}

let idemSeq = 0;
const nid = (p) => `qa-web-${p}-${Date.now().toString(36)}-${++idemSeq}`;

async function api(method, path, token, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (opts.idem) headers['Idempotency-Key'] = opts.idem;
  if (opts.ifMatch !== undefined) headers['If-Match'] = '"' + opts.ifMatch + '"';
  const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text };
}

async function ensureSubject(adminTok, subject, role, actions) {
  const m = await api('POST', '/api/v2/members', adminTok,
    { subject, department: 'dept-default', enabled: true, reason: 'QA 浏览器走查主体' }, { idem: nid('mem-' + subject) });
  if (m.status !== 201 && m.status !== 409) throw new Error(`member ${subject}: ${m.status} ${m.text.slice(0, 160)}`);
  for (const [r, action] of actions) {
    const g = await api('POST', '/api/v2/role-grants', adminTok,
      { subject, department: 'dept-default', role: r, action, scope: { factoryId: 'factory-default' }, effect: 'allow', reason: 'QA 浏览器走查授权' },
      { idem: nid('grant-' + subject + '-' + action) });
    if (g.status !== 201 && g.status !== 409) throw new Error(`grant ${subject}/${action}: ${g.status} ${g.text.slice(0, 160)}`);
  }
}

const tokOf = {};
async function seedAll() {
  const login = await api('POST', '/api/v1/auth/login', null, { username: 'admin', password: ADMIN_PASS });
  if (login.status !== 200 || !login.json?.token) throw new Error('admin login failed: ' + login.status + ' ' + login.text.slice(0, 160));
  const admin = login.json.token;
  evidence.seeds.adminLogin = { status: login.status, role: login.json.user?.role };

  // 主体：qa-full（platform_admin 声明 + 广泛只读授权，用于导航/61 路由）、
  //       qa-ops（ops 角色：容量台账/B/D 写读）、qa-planner（planner）、qa-viewer（仅 capacity.read）、qa-stranger（无授权）。
  await ensureSubject(admin, 'qa-full', 'admin', [
    ['admin', 'factory.read'], ['admin', 'center.read'], ['admin', 'center.manage'], ['admin', 'factory.create'],
    ['admin', 'factory.bind'], ['admin', 'build.write'], ['admin', 'build.read'], ['admin', 'binding.manage'],
    ['admin', 'binding.read'], ['admin', 'placement.manage'], ['admin', 'placement.read'],
    ['admin', 'eligibility.manage'], ['admin', 'eligibility.read'], ['admin', 'member.manage'], ['admin', 'grant.manage'], ['admin', 'audit.read'],
    ['finance', 'usage.read'], ['finance', 'billing.read'], ['finance', 'cost.read'], ['finance', 'profit.read'],
    ['finance', 'bill.read'], ['finance', 'account.read'], ['finance', 'reconciliation.read'], ['finance', 'export'], ['finance', 'charge.read'],
    ['planner', 'capacity.read'], ['planner', 'inventory.read'], ['planner', 'plan.read'], ['planner', 'reservation.read'],
    ['planner', 'reservation.write'], ['planner', 'demand.write'], ['planner', 'demand.read'], ['planner', 'offer.read'], ['planner', 'demand.submit'],
    ['sales', 'customer.read'], ['sales', 'opportunity.read'], ['sales', 'requirement.read'], ['sales', 'quote.read'], ['sales', 'price.read'], ['sales', 'contract.read'],
    ['ops', 'line.read'], ['ops', 'routing.policy'], ['ops', 'routing.replay'], ['ops', 'routing.trace'], ['ops', 'batch.read'], ['ops', 'batch.write'],
    ['qa', 'recipe.read'], ['qa', 'baseline.read'],
  ]);
  await ensureSubject(admin, 'qa-ops', 'ops', [
    ['ops', 'capacity.read'], ['ops', 'reservation.read'], ['ops', 'reservation.write'], ['ops', 'line.read'], ['ops', 'plan.read'],
    ['ops', 'node.accept'], ['ops', 'node.release'], ['ops', 'binding.manage'], ['ops', 'binding.read'],
    ['ops', 'placement.manage'], ['ops', 'placement.read'], ['ops', 'eligibility.read'],
  ]);
  await ensureSubject(admin, 'qa-planner', 'planner', [
    ['planner', 'demand.write'], ['planner', 'inventory.read'], ['planner', 'placement.read'], ['planner', 'eligibility.read'],
    ['planner', 'capacity.read'], ['planner', 'plan.read'], ['planner', 'reservation.read'], ['planner', 'reservation.write'],
    ['planner', 'offer.read'], ['planner', 'demand.read'],
  ]);
  await ensureSubject(admin, 'qa-viewer', 'planner', [['planner', 'capacity.read']]);
  tokOf.full = mint('qa-full', 'platform_admin');
  tokOf.ops = mint('qa-ops', 'ops');
  tokOf.planner = mint('qa-planner', 'planner');
  tokOf.viewer = mint('qa-viewer', 'planner');
  tokOf.stranger = mint('qa-stranger', 'planner');
  tokOf.admin = admin;

  // ---- 数据夹具：中心/工厂（B 页面展示） ----
  const c1r = await api('POST', '/api/v2/compute-centers', admin,
    { code: 'hz-01', region: 'hangzhou', zone: 'hz-a', timezone: 'Asia/Shanghai', providerRef: 'mock://p', networkProfileRef: 'net-a', reason: 'QA 页面夹具' },
    { idem: nid('center') });
  const c1 = c1r.json || {};
  const val = await api('POST', `/api/v2/compute-centers/${c1.id}/validate`, admin, { verified: true, reason: 'QA 页面夹具' }, { idem: nid('validate') });
  const f1r = await api('POST', '/api/v2/compute-factories', admin,
    { name: '杭州一厂', centerId: c1.id, ownerId: 'qa-owner', timezone: 'Asia/Shanghai', reason: 'QA 页面夹具' }, { idem: nid('factory') });
  evidence.seeds.center = { id: c1.id, code: c1.code, validate: val.status, factory: f1r.json?.factory?.id, pool: f1r.json?.pool?.poolId };

  // ---- 数据夹具：交付批次 + 节点验收（B 页面/池数据） ----
  const dlv = await api('POST', '/api/v2/deliveries', tokOf.planner,
    { factoryId: 'factory-default', externalId: 'QA-WEB-001', providerId: 'prov-qa', centerId: c1.id, machine: 'H800-8', totalCards: 8, reason: 'QA 页面夹具' },
    { idem: nid('dlv') });
  const dlvId = dlv.json?.id;
  const acc = await api('POST', `/api/v2/deliveries/${dlvId}/accept-nodes`, tokOf.ops,
    { nodes: [{ externalNodeId: 'web-n1', serialRef: 'SN-WEB-1', machine: 'H800-8', rack: 'A-01', managementAddr: '10.9.9.9', cardCount: 8, deviceUuids: Array.from({ length: 8 }, (_, i) => `WU-${i + 1}`) }], reason: 'QA 页面夹具验收' },
    { idem: nid('accept') });
  evidence.seeds.delivery = { id: dlvId, accept: acc.status };

  // ---- 数据夹具：D 产线选址 + 服务绑定（D 页面行） ----
  const lp = await api('POST', '/api/v2/line-placements', tokOf.ops,
    { lineRevisionId: 'rev-e-a', clusterId: 'cluster-qa', placementVersion: 1, reason: 'QA 页面夹具选址' }, { idem: nid('placement') });
  let lpAccept = null;
  if (lp.status === 201 && lp.json?.id) {
    lpAccept = await api('POST', `/api/v2/line-placements/${lp.json.id}/accept`, tokOf.ops,
      { acceptanceRef: 'qa-accept-1', reason: '联合验收通过' }, { idem: nid('placement-accept'), ifMatch: lp.json.revision });
  }
  const sb = await api('POST', '/api/v2/service-bindings', tokOf.ops,
    { serviceId: 'svc-qa', lineRevisionId: 'rev-e-a', endpointId: 'ep-e-a', policyVersion: 'p1', weight: 10, reason: 'QA 页面夹具绑定' },
    { idem: nid('binding') });
  let sbProbe = null, sbPublish = null;
  if (sb.status === 201 && sb.json?.id) {
    sbProbe = await api('POST', `/api/v2/service-bindings/${sb.json.id}/probe`, tokOf.ops,
      { healthy: true, reason: '探活通过' }, { idem: nid('probe'), ifMatch: sb.json.revision });
    const rev2 = sbProbe?.json?.revision ?? sb.json.revision;
    sbPublish = await api('POST', `/api/v2/service-bindings/${sb.json.id}/publish?reason=发布`, tokOf.ops, {},
      { idem: nid('publish'), ifMatch: rev2 });
  }
  evidence.seeds.d = {
    placement: { status: lp.status, id: lp.json?.id, accept: lpAccept?.status },
    binding: { status: sb.status, id: sb.json?.id, probe: sbProbe?.status, publish: sbPublish?.status, finalStatus: sbPublish?.json?.status || sbProbe?.json?.status || sb.json?.status },
  };

  // ---- 数据夹具：E 容量锁定（真实 POST /api/v2/reservations，逐窗两条台账 + B 线一条） ----
  const lock1 = await api('POST', '/api/v2/reservations', tokOf.ops,
    { contractId: 'c-qa-web', serviceItemId: 'si-qa-a1', lineId: 'ln-e-a', windowStart: '2027-01-01T00:00:00Z', windowEnd: '2027-02-01T00:00:00Z', inputTps: 25000, outputTps: 5000, reason: 'QA 页面夹具锁定' }, { idem: nid('lock1') });
  const lock2 = await api('POST', '/api/v2/reservations', tokOf.ops,
    { contractId: 'c-qa-web', serviceItemId: 'si-qa-a2', lineId: 'ln-e-a', windowStart: '2027-02-01T00:00:00Z', windowEnd: '2027-03-01T00:00:00Z', inputTps: 10000, outputTps: 2000, reason: 'QA 页面夹具锁定2' }, { idem: nid('lock2') });
  const lock3 = await api('POST', '/api/v2/reservations', tokOf.ops,
    { contractId: 'c-qa-web', serviceItemId: 'si-qa-b1', lineId: 'ln-e-b', windowStart: '2027-01-01T00:00:00Z', windowEnd: '2027-02-01T00:00:00Z', inputTps: 5000, outputTps: 1000, reason: 'QA 页面夹具锁定B' }, { idem: nid('lock3') });
  evidence.seeds.e = { lock1: lock1.status, lock2: lock2.status, lock3: lock3.status };
}

const shots = [];
async function shot(name) {
  const p = join(SHOTS, `${name}.png`);
  await cdp.screenshot(p);
  shots.push(p);
  return p;
}
async function gotoAs(token, path) {
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(token)})`);
  await cdp.navigate(BASE + path);
  await sleep(150);
  // 强制整页重载：确保 App 用 localStorage 中的新令牌重新启动（同路径二次导航不保证重载）。
  await cdp.send('Page.reload');
  await sleep(1300);
}
async function text() { return (await cdp.text()) || ''; }
async function waitText(needle, timeout = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await text();
    if (s.includes(needle)) return s;
    await sleep(200);
  }
  return await text();
}

let cdp = null;
let CHROME = null;

async function main() {
  await seedAll();

  CHROME = launch({ port: CHROME_PORT });
  cdp = await newTab(CHROME.port);

  // 设置 qa-full 令牌（平台管理员声明 + 广泛只读授权）并重载。
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(tokOf.full)}); location.reload();`);
  await sleep(1500);
  await waitText('经营总览', 8000);

  // ==================== 1) 八项导航 ====================
  const navLabels = await cdp.eval(`[...document.querySelectorAll('.side-nav .nav-top .tx')].map(x => (x.textContent||'').trim())`);
  const expectedGroups = ['经营总览', '商务管理', '算力管理', '模型管理', '生产管理', 'Token 服务', '财务管理', '系统管理'];
  const missingGroups = expectedGroups.filter(g => !(navLabels || []).includes(g));
  const passNav = (navLabels || []).length === 8 && missingGroups.length === 0;
  ok('E2E.NAV', '八项导航 8 个业务分组全部渲染', passNav, `labels=${JSON.stringify(navLabels)} missing=${JSON.stringify(missingGroups)}`);
  await shot('01-overview-nav');

  // ==================== 2) 61 条旧深链重定向（保留 ?query/#hash） ====================
  ok('E2E.MANIFEST', '61 条旧路由清单计数', count61 === 61, `count=${count61}`);
  let deepOk = 0;
  const deepFails = [];
  for (const r of ROUTES61) {
    const q = `?qa=${r.id}&v=2`;
    const h = `#sec-${r.id}`;
    await cdp.navigate(`${BASE}/${r.id}${q}${h}`);
    await sleep(350);
    const loc = await cdp.eval(`({ path: location.pathname, search: location.search, hash: location.hash })`);
    const pass = loc?.path === r.path && loc?.search === q && loc?.hash === h;
    if (pass) deepOk++; else deepFails.push({ id: r.id, want: r.path + q + h, got: `${loc?.path}${loc?.search}${loc?.hash}` });
  }
  ok('E2E.DEEP61', '61 条旧深链 → 规范路径并保留 query/hash', deepOk === 61,
    `pass=${deepOk}/61 fails=${JSON.stringify(deepFails.slice(0, 5))}`);
  // 新入口可达（规范路径不被二次跳转）
  let newOk = 0; const newFails = [];
  for (const n of NEW_ENTRIES_V21) {
    await cdp.navigate(`${BASE}${n.path}`);
    await sleep(350);
    const loc = await cdp.eval(`({ path: location.pathname })`);
    if (loc?.path === n.path) newOk++; else newFails.push({ path: n.path, got: loc?.path });
  }
  ok('E2E.NEW5', '5 个 V2.1 新入口路径稳定可达', newOk === NEW_ENTRIES_V21.length,
    `pass=${newOk}/${NEW_ENTRIES_V21.length} fails=${JSON.stringify(newFails)}`);

  // ==================== 3) 视口 1440 / 768 / 360 ====================
  for (const vp of VIEWPORTS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false });
    await gotoAs(tokOf.full, '/compute/centers');
    await waitText('算力中心', 5000);
    await shot(`viewport-${vp.name}-centers`);
    const m = await cdp.eval(`({ iw: window.innerWidth, sw: document.documentElement.scrollWidth, hasMobileMenu: !!document.querySelector('.mobile-only'), hasCollapse: !!document.querySelector('.desktop-only') })`);
    ok(`E2E.VP.${vp.name}`, `${vp.width}px 页面可渲染且无页面级横向溢出`, !!m && m.sw <= vp.width + 2,
      `innerWidth=${m?.iw} scrollWidth=${m?.sw} mobileMenu=${m?.hasMobileMenu} collapse=${m?.hasCollapse}`);
  }
  // 768 折叠侧栏 + 360 移动抽屉（用可正常渲染的算力中心页；/overview 崩溃见下）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false });
  await gotoAs(tokOf.full, '/compute/centers');
  await waitText('算力中心', 5000);
  const collapsedBefore = await cdp.eval(`document.querySelector('aside.side')?.className || ''`);
  const clicked = await cdp.eval(`(() => { const b = document.querySelector('.desktop-only'); if (!b) return false; b.click(); return true; })()`);
  await sleep(300);
  const collapsedAfter = await cdp.eval(`document.querySelector('aside.side')?.className || ''`);
  ok('E2E.VP.768.collapse', '768px 侧栏可收起', clicked && collapsedBefore.includes('side') && !collapsedBefore.includes('collapsed') && collapsedAfter.includes('collapsed'),
    `before="${collapsedBefore}" after="${collapsedAfter}"`);
  await shot('viewport-768-collapsed');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: true });
  await gotoAs(tokOf.full, '/compute/centers');
  await waitText('算力中心', 5000);
  const mobOpen = await cdp.eval(`(() => { const b = document.querySelector('.mobile-only'); if (!b) return false; b.click(); return true; })()`);
  await sleep(300);
  const sideCls = await cdp.eval(`document.querySelector('aside.side')?.className || ''`);
  ok('E2E.VP.360.drawer', '360px 导航收抽屉可打开', mobOpen && sideCls.includes('mobile-open'), `className="${sideCls}"`);
  await shot('viewport-360-drawer');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 空库运营总览页（既有 V2.0 页面）：核对空商品/告警/审计时是否可渲染（缺陷候选 D-B-02）
  await gotoAs(tokOf.full, '/overview');
  await sleep(600);
  const overviewText = await text();
  const overviewOk = overviewText.includes('运营总览') || overviewText.includes('经营驾驶舱');
  ok('E2E.OVERVIEW', '空库下 /overview 运营总览页可渲染（空数组不崩溃）', overviewOk,
    `bodyLen=${overviewText.length} hasTitle=${overviewOk}（空库 productsRanking/alerts/auditLogs 为 JSON null → 页面 .map 崩溃，缺陷 D-B-02）`);
  await shot('00-overview-empty');

  // ==================== 4) B 页面 ====================
  await gotoAs(tokOf.full, '/compute/centers');
  let t = await waitText('算力中心', 6000);
  const centersHasRow = t.includes('hz-01') && t.includes('杭州') === false ? t.includes('hz-01') : t.includes('hz-01');
  ok('E2E.B.centers', '算力中心页：标题 + 中心行 + 模拟标识',
    t.includes('算力中心') && t.includes('hz-01') && t.includes('模拟环境'),
    `hasTitle=${t.includes('算力中心')} hasRow=${t.includes('hz-01')} mockMarker=${t.includes('模拟环境')}`);
  await shot('02-compute-centers');

  await gotoAs(tokOf.ops, '/compute/pool');
  t = await waitText('算力池', 6000);
  // 页面调用 /api/v2/nodes 等未带 factoryId，真实作用域授权下 403（缺陷 D-B-01）→ 页面回落空态。
  const poolEmpty = t.includes('暂无可检索节点');
  evidence.pages.pool = { title: t.includes('算力池'), empty: poolEmpty };
  ok('E2E.B.pool', '算力池页：标题 + 可渲染（记录 D-B-01 空态表现）',
    t.includes('算力池') && !t.includes('当前权限无法访问此页面'),
    `title=${t.includes('算力池')} emptyState=${poolEmpty}（D-B-01: 页面 /api/v2/nodes 无 factoryId → 403）`);
  await shot('03-compute-pool');

  await gotoAs(tokOf.planner, '/compute/demands');
  t = await waitText('算力申请', 6000);
  ok('E2E.B.demands', '算力申请页：标题 + 需求/交付/试租分区',
    t.includes('算力申请') && t.includes('需求') && t.includes('交付'),
    `title=${t.includes('算力申请')} tabs=${JSON.stringify(['需求', '交付', '试租'].map(x => t.includes(x)))}`);
  await shot('04-compute-demands');

  await gotoAs(tokOf.full, '/compute/build');
  t = await waitText('投建向导', 6000);
  ok('E2E.B.build', '投建向导前两步：中心与工厂 / 节点交付',
    t.includes('投建向导') && t.includes('中心与工厂') && t.includes('节点交付') && t.includes('第 1 步'),
    `title=${t.includes('投建向导')} step1=${t.includes('中心与工厂')} step2=${t.includes('节点交付')}`);
  await shot('05-build-wizard');

  // ==================== 5) D 页面 ====================
  await gotoAs(tokOf.ops, '/services/bindings');
  t = await waitText('服务接入', 6000);
  ok('E2E.D.bindings', '服务接入页：标题 + 模拟标识 + 绑定行',
    t.includes('服务接入') && t.includes('模拟环境') && t.includes('svc-qa') && t.includes('ep-e-a'),
    `title=${t.includes('服务接入')} mock=${t.includes('模拟环境')} row=${t.includes('svc-qa')}/${t.includes('ep-e-a')}`);
  await shot('06-service-bindings');

  await gotoAs(tokOf.ops, '/production-line/placement');
  t = await waitText('产线选址与联合验收', 6000);
  ok('E2E.D.placement', '产线选址页：标题 + 模拟标识 + 选址行',
    t.includes('产线选址与联合验收') && t.includes('模拟环境') && t.includes('rev-e-a') && t.includes('cluster-qa'),
    `title=${t.includes('产线选址与联合验收')} mock=${t.includes('模拟环境')} row=${t.includes('rev-e-a')}/${t.includes('cluster-qa')}`);
  await shot('07-line-placement');

  await gotoAs(tokOf.ops, '/production-line/endpoint-tech');
  t = await waitText('端点技术视图', 6000);
  ok('E2E.D.endpointTech', '端点技术视图：标题 + 模拟标识 + 端点行',
    t.includes('端点技术视图') && t.includes('模拟环境') && t.includes('ep-e-a') && t.includes('mock.qa'),
    `title=${t.includes('端点技术视图')} mock=${t.includes('模拟环境')} row=${t.includes('ep-e-a')}/${t.includes('mock.qa')}`);
  await shot('08-endpoint-tech');

  // ==================== 6) E 产能台账 ====================
  await gotoAs(tokOf.ops, '/capacity/ledger');
  t = await waitText('产能台账', 7000);
  const kpiGroups = ['可承诺产能', '已锁定产能', '剩余可售', '保障缺口'];
  const missingKpi = kpiGroups.filter(k => !t.includes(k));
  ok('E2E.E.ledgerKpi', '产能台账页：C/L/S/gap 四组 KPI 均渲染（输入/输出双维）',
    t.includes('产能台账') && missingKpi.length === 0 && (t.match(/输入/g) || []).length >= 4 && (t.match(/输出/g) || []).length >= 4,
    `missing=${JSON.stringify(missingKpi)} 输入x${(t.match(/输入/g) || []).length} 输出x${(t.match(/输出/g) || []).length}`);
  // 逐窗双维：读取台账表格行（列：产线/机型/部署方式/时间窗/可承诺 输入/输出/已锁定 输入/输出/可售输入/可售输出/保障缺口 输入/输出/状态/操作）
  const capRows = await cdp.eval(`[...document.querySelectorAll('table.tbl tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.innerText||'').trim()))`);
  evidence.pages.capacityRows = capRows;
  const rowWindows = new Set((capRows || []).map(r => r[3]));
  const rowA1 = (capRows || []).find(r => r[0] && r[0].includes('产线A-分离线') && (r[3] || '').includes('2027') && (r[4] || '').includes('30,000'));
  const rowA2 = (capRows || []).find(r => r[0] && r[0].includes('产线A-分离线') && (r[4] || '').includes('20,000') && (r[5] || '').includes('10,000'));
  const rowB1 = (capRows || []).find(r => r[0] && r[0].includes('产线B-混合线') && (r[4] || '').includes('20,000') && (r[5] || '').includes('5,000'));
  const dualOK = !!rowA1 && (rowA1[4] || '').includes('30,000') && (rowA1[4] || '').includes('6,000') &&
    (rowA1[5] || '').includes('25,000') && (rowA1[5] || '').includes('5,000') &&
    (rowA1[8] || '').includes('0 / 0');
  ok('E2E.E.windowDualDim', '产能台账逐窗双维：多时窗行 + C/L/S/gap 输入/输出双维数值',
    (capRows || []).length >= 3 && rowWindows.size >= 2 && dualOK && !!rowA2 && !!rowB1,
    `rows=${(capRows || []).length} distinctWindows=${rowWindows.size} A-w1-dual=${dualOK} A-w2=${!!rowA2} B-w1=${!!rowB1} windows=${JSON.stringify([...rowWindows])}`);
  const hasMock = t.includes('模拟环境') || t.includes('模拟数据');
  ok('E2E.E.mockMark', 'E 产能台账页展示「模拟环境」标识', hasMock,
    `mockMarker=${hasMock}（B/D 页均展示模拟环境；E 台账页未见标识 → 缺陷 D-E-01）`);
  await shot('09-capacity-ledger');

  // 空态降级：搜索过滤到无结果
  await cdp.fill('input[aria-label="搜索产线"]', '不存在的产线XYZ');
  await sleep(600);
  t = await text();
  const emptyState = t.includes('暂无产能台账');
  ok('E2E.E.emptyState', '产能台账空态降级：筛选无结果展示空态提示与恢复路径', emptyState,
    `空态=${emptyState} hasDesc=${t.includes('无可承诺产能记录') || t.includes('暂无产能台账')}`);
  await shot('10-capacity-empty');
  await cdp.fill('input[aria-label="搜索产线"]', '');
  await sleep(400);

  // 权限过滤：只读角色（仅 capacity.read）可看台账但无「锁定产能」写按钮
  await gotoAs(tokOf.viewer, '/capacity/ledger');
  t = await waitText('产能台账', 6000);
  await sleep(400);
  const viewerBtns = await cdp.eval(`[...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean)`);
  const viewerHasBtn = (viewerBtns || []).some(x => x.includes('锁定产能'));
  ok('E2E.E.permViewer', '只读角色：台账可读、锁定产能写按钮隐藏', t.includes('产能台账') && !viewerHasBtn && !t.includes('当前权限无法访问此页面'),
    `title=${t.includes('产能台账')} hasLockBtn=${viewerHasBtn} denied=${t.includes('当前权限无法访问此页面')} btns=${JSON.stringify((viewerBtns || []).slice(0, 8))}`);
  await shot('11-capacity-viewer');

  // 权限过滤：无授权主体访问台账 → 无权限页
  await gotoAs(tokOf.stranger, '/capacity/ledger');
  t = await waitText('当前权限无法访问此页面', 6000);
  ok('E2E.E.permDeny', '无授权角色访问产能台账 → 显示无权限页', t.includes('当前权限无法访问此页面'),
    `denied=${t.includes('当前权限无法访问此页面')}`);
  await shot('12-access-denied');

  // 权限过滤：ops 无 center.read/factory.read → 算力中心页无权限
  await gotoAs(tokOf.ops, '/compute/centers');
  t = await waitText('当前权限无法访问此页面', 6000);
  ok('E2E.B.permDeny', 'ops 角色访问算力中心（无 center/factory 读动作）→ 无权限页',
    t.includes('当前权限无法访问此页面'), `denied=${t.includes('当前权限无法访问此页面')}`);
  await shot('13-centers-denied');

  // ==================== 汇总 ====================
  const pass = R.filter(r => r.pass).length;
  const fail = R.filter(r => !r.pass).length;
  const out = {
    generatedAt: new Date().toISOString(),
    env: { base: BASE, node: process.version, platform: process.platform, chrome: CHROME_BIN_DESC(), isolated: true },
    fixture: '隔离 server + /tmp 数据目录 + QA 夹具（M1 两产线/两时窗快照/两端点 + HTTP 建中心/工厂/交付/节点/选址/绑定 + 真实锁定）',
    label: '页面点击 + HTTP 调用（D4，真实 headless Chrome）',
    summary: { total: R.length, pass, fail, skip: skips.length },
    results: R,
    failures,
    skips,
    evidence,
    shots,
  };
  mkdirSync(dirname(EVIDENCE), { recursive: true });
  writeFileSync(EVIDENCE, JSON.stringify(out, null, 2));
  console.log(`\n结果: ${pass}/${R.length} 通过, ${fail} 失败, ${skips.length} 跳过; 截图 ${SHOTS}; 证据 ${EVIDENCE}`);
  process.exit(fail === 0 ? 0 : 1);
}

function CHROME_BIN_DESC() { return process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; }

main().catch((e) => {
  console.error('浏览器走查异常:', (e && e.stack) || e);
  try { if (CHROME?.proc) CHROME.proc.kill(); } catch {}
  process.exit(2);
}).finally(() => {
  try { if (CHROME?.proc) CHROME.proc.kill(); } catch {}
});