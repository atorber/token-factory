// V21-25 六步向导 + V21-26 窄屏差异 W-track 真实浏览器逐步验收（真实 headless Chrome + 空库隔离 server）。
// 业务对象全部由页面点击/填写/提交经真实 HTTP API 创建；仅通过授权 API 配置角色成员与授权。
import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.TF_BASE || 'http://127.0.0.1:18320';
const SECRET = process.env.W_JWT_SECRET || 'qa-w-isolated-jwt-secret-0123456789abcdef';
const ADMIN_PASS = process.env.W_ADMIN_PASS || 'bootstrap-pass-wizard-123456';
const SHOTS = resolve(process.env.W_SHOTS || join(HERE, 'shots'));
const OUT = resolve(process.env.W_EVIDENCE || join(HERE, 'w-e2e-results.json'));
const CHROME_PORT = Number(process.env.W_CDP_PORT || (9550 + (process.pid % 300)));
mkdirSync(SHOTS, { recursive: true });

const R = [];
const failures = [];
const skips = [];
const evidence = { actions: [], apiCalls: [], screenshots: [], checks: {}, data: {} };
function ok(id, name, pass, detail = '') {
  R.push({ id, name, pass: !!pass, detail: String(detail).slice(0, 700) });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name}${detail ? ' | ' + String(detail).slice(0, 300) : ''}`);
  if (!pass) failures.push({ id, name, detail: String(detail).slice(0, 700) });
  return !!pass;
}
function stepLog(label, detail = '') {
  const item = { at: new Date().toISOString(), label, detail: String(detail) };
  evidence.actions.push(item);
}
function skip(id, name, detail) {
  skips.push({ id, name, detail }); console.log(`SKIP | ${id} ${name} | ${detail}`);
}

const b64u = (s) => Buffer.from(s).toString('base64url');
function mint(sub, role, name) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64u(JSON.stringify({ sub, usr: sub, name: name || sub, role, avatar: '', iat: now, exp: now + 3600 }));
  return h + '.' + p + '.' + createHmac('sha256', SECRET).update(h + '.' + p).digest('base64url');
}
let seq = 0;
const idem = (p) => `w-e2e-${p}-${Date.now().toString(36)}-${++seq}`;
let apiLogged = false;
async function api(method, path, token, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (opts.idem) headers['Idempotency-Key'] = opts.idem;
  if (opts.ifMatch !== undefined) headers['If-Match'] = '"' + opts.ifMatch + '"';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  if (apiLogged) evidence.apiCalls.push({ method, path, status: res.status, body: body || null });
  return { status: res.status, json, text, headers: res.headers };
}

let cdp = null;
let CHROME = null;

/* ---------------- 浏览器辅助 ---------------- */
async function shot(name) {
  const p = join(SHOTS, name);
  await cdp.screenshot(p);
  evidence.screenshots.push(p);
  return p;
}
async function waitText(needle, timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await cdp.text().catch(() => '');
    if (s.includes(needle)) return true;
    await sleep(120);
  }
  return false;
}
async function waitApp(targetText = '', timeout = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const st = await cdp.eval(`(() => {
      if (document.readyState !== 'complete' || !document.body) return null;
      const t = document.body.innerText || '';
      if (/正在连接平台服务|正在读取权限|正在加载当前身份/.test(t)) return { ready: false, text: t.slice(0, 80) };
      if (!document.querySelector('.side-nav, main')) return { ready: false };
      return { ready: true, text: t };
    })()`).catch(() => null);
    if (st?.ready) {
      if (!targetText || st.text.includes(targetText)) return true;
    }
    await sleep(120);
  }
  return false;
}
async function gotoAs(token, path, targetText = '') {
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(token)});`);
  await cdp.send('Page.navigate', { url: BASE + path });
  await sleep(180);
  return await waitApp(targetText);
}
async function reloadAsCurrent(targetText = '') {
  await cdp.send('Page.reload');
  await sleep(200);
  return await waitApp(targetText);
}
async function fill(aria, value) {
  const sel = `input[aria-label=${JSON.stringify(aria)}]`;
  await cdp.fill(sel, String(value));
}
async function clickButton(text, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const r = await cdp.eval(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === ${JSON.stringify(text)});
      if (!b) return { clicked: false, reason: 'not-found' };
      if (b.disabled) return { clicked: false, reason: 'disabled', text: (b.innerText || '').trim() };
      b.click(); return { clicked: true };
    })()`).catch(() => ({ clicked: false, reason: 'eval-error' }));
    if (r?.clicked) return true;
    await sleep(100);
  }
  return false;
}
async function currentHandoff() {
  return (await cdp.eval(`document.querySelector('[data-wizard-handoff]')?.getAttribute('href') || ''`)) || '';
}
async function activeStep() {
  return (await cdp.eval(`document.querySelector('.wiz-step-btn.on')?.getAttribute('data-wizard-step') || ''`)) || '';
}
async function bodyText() { return (await cdp.text().catch(() => '')) || ''; }

/* ---------------- 授权配置（访问配置，非业务数据） ---------------- */
const SUBJECTS = {
  center: { sub: 'w-center', role: 'platform_admin', name: '中心管理员' },
  planner: { sub: 'w-planner', role: 'planner', name: '计划员' },
  ops: { sub: 'w-ops', role: 'ops', name: '节点运维' },
  line: { sub: 'w-line', role: 'ops', name: '产线工程师' },
  comm: { sub: 'w-comm', role: 'commerce', name: '商务专员' },
  stranger: { sub: 'w-stranger', role: 'planner', name: '无授权访客' },
};
let ADMIN_TOKEN = '';
async function ensureMember(subject) {
  const m = await api('POST', '/api/v2/members', ADMIN_TOKEN, {
    subject, department: 'dept-default', enabled: true, reason: '投建向导验收访问配置',
  }, { idem: idem('mem-' + subject) });
  if (![201, 409].includes(m.status)) throw new Error(`member ${subject}: ${m.status} ${m.text.slice(0, 160)}`);
}
const grantIds = {};
async function ensureGrant(subject, role, action, factoryId = 'factory-default', extraScope = {}) {
  await ensureMember(subject);
  const g = await api('POST', '/api/v2/role-grants', ADMIN_TOKEN, {
    subject, department: 'dept-default', role, action,
    scope: { factoryId, ...extraScope }, fields: [], effect: 'allow', reason: '投建向导验收访问配置',
  }, { idem: idem('grant-' + subject + '-' + role + '-' + action + '-' + factoryId) });
  if (![201, 409].includes(g.status)) throw new Error(`grant ${subject}/${role}/${action}/${factoryId}: ${g.status} ${g.text.slice(0, 160)}`);
  if (g.json?.id) grantIds[`${subject}|${action}|${factoryId}`] = { id: g.json.id, revision: g.json.revision || 1 };
  return g.json;
}
async function setupAccess() {
  const login = await api('POST', '/api/v1/auth/login', null, { username: 'admin', password: ADMIN_PASS });
  if (login.status !== 200 || !login.json?.token) throw new Error('admin login failed');
  ADMIN_TOKEN = login.json.token;
  const defs = [
    ['w-center', 'admin', ['center.manage', 'center.read', 'factory.create', 'factory.read', 'build.read', 'build.write']],
    ['w-planner', 'planner', ['demand.write', 'inventory.read', 'capacity.read', 'reservation.read', 'reservation.write', 'offer.read']],
    ['w-ops', 'ops', ['node.accept', 'line.deploy', 'line.read', 'binding.manage', 'binding.read', 'placement.manage', 'placement.read', 'cluster.manage', 'cluster.read', 'clusterGroup.manage', 'clusterGroup.read', 'operation.create', 'operation.read', 'takeover.read', 'routing.policy', 'routing.replay', 'routing.trace', 'placement.preview', 'placement.reserve']],
    ['w-line', 'ops', ['line.deploy', 'line.read', 'placement.manage', 'placement.read']],
    ['w-comm', 'commerce', ['customer.write', 'customer.read', 'price.publish', 'price.read', 'contract.write', 'contract.read', 'contract.sign', 'contract.activate']],
  ];
  for (const [sub, role, acts] of defs) {
    for (const a of acts) await ensureGrant(sub, role, a);
  }
  // 角色允许的附加动作（同一主体按需承接跨角色步骤；授权仍按角色动作表校验）
  await ensureGrant('w-planner', 'ops', 'node.accept');
  await ensureGrant('w-planner', 'admin', 'build.read');
  await ensureGrant('w-planner', 'admin', 'build.write');
  await ensureGrant('w-line', 'engineer', 'recipe.write');
  await ensureGrant('w-line', 'engineer', 'recipe.read');
  await ensureGrant('w-line', 'qa', 'baseline.publish');
  await ensureGrant('w-line', 'qa', 'baseline.read');
  await ensureGrant('w-line', 'qa', 'recipe.read');
  await ensureGrant('w-line', 'admin', 'build.read');
  await ensureGrant('w-line', 'admin', 'build.write');
  await ensureGrant('w-comm', 'ops', 'binding.manage');
  await ensureGrant('w-comm', 'ops', 'routing.policy');
  await ensureGrant('w-comm', 'ops', 'routing.trace');
  await ensureGrant('w-comm', 'planner', 'capacity.read');
  await ensureGrant('w-comm', 'finance', 'usage.read');
  await ensureGrant('w-comm', 'finance', 'billing.read');
  await ensureGrant('w-comm', 'admin', 'build.read');
  await ensureGrant('w-comm', 'admin', 'build.write');
  // 主体 token（各自身份角色；仅 w-center 使用平台管理员身份以进入中心管理入口）
  // 注：login 后 admin token 用于后续授权配置，不用于业务写入。
  stepLog('访问配置：角色成员与默认工厂授权创建完成（无业务数据预置）');
}
async function grantNewFactoryRoles(factoryId, centerId) {
  const grants = [
    ['w-center', 'admin', 'build.read'], ['w-center', 'admin', 'build.write'],
    ['w-planner', 'admin', 'build.read'], ['w-planner', 'admin', 'build.write'],
    ['w-planner', 'planner', 'inventory.read'],
    ['w-ops', 'admin', 'build.read'], ['w-ops', 'admin', 'build.write'],
    ['w-line', 'admin', 'build.read'], ['w-line', 'admin', 'build.write'],
    ['w-comm', 'admin', 'build.read'], ['w-comm', 'admin', 'build.write'],
  ];
  for (const [subject, role, action] of grants) await ensureGrant(subject, role, action, factoryId);
  stepLog('访问配置：新工厂权限授予后续步骤负责人', `factoryId=${factoryId}`);
}

let TOK = {};
function buildRoleTokens() {
  TOK = {
    center: mint(SUBJECTS.center.sub, SUBJECTS.center.role, SUBJECTS.center.name),
    planner: mint(SUBJECTS.planner.sub, SUBJECTS.planner.role, SUBJECTS.planner.name),
    ops: mint(SUBJECTS.ops.sub, SUBJECTS.ops.role, SUBJECTS.ops.name),
    line: mint(SUBJECTS.line.sub, SUBJECTS.line.role, SUBJECTS.line.name),
    comm: mint(SUBJECTS.comm.sub, SUBJECTS.comm.role, SUBJECTS.comm.name),
    stranger: mint(SUBJECTS.stranger.sub, SUBJECTS.stranger.role, SUBJECTS.stranger.name),
  };
}

/* ---------------- 主流程 ---------------- */
async function main() {
  await setupAccess();
  buildRoleTokens();
  CHROME = launch({ port: CHROME_PORT });
  cdp = await newTab(CHROME_PORT);

  /* ========== 第 1 步：中心与工厂 ========== */
  let ready = await gotoAs(TOK.center, '/compute/build', '投建向导');
  ok('W1.OPEN', '第 1 步入口 /compute/build 可打开且为空库初始态', ready && (await bodyText()).includes('第 1 步 · 中心与工厂') && !(await bodyText()).includes('已创建中心'),
    `ready=${ready} url=${await cdp.eval('location.pathname')}`);
  await fill('中心编码', 'hz-w01');
  await fill('地域', 'hangzhou');
  await fill('工厂名称', '第一条推理工厂');
  await shot('01-step1-center-factory.png');
  const clickedCreate = await clickButton('创建中心与工厂');
  const createdOk = clickedCreate && await waitText('已创建中心', 10000);
  const createdText = await bodyText();
  const mCenter = createdText.match(/已创建中心\s+([^\s]+)\s+与工厂\s+([^\s（]+)/);
  const factoryId = await cdp.eval(`localStorage.getItem('tf_wizard_factory') || ''`);
  const centerId = await cdp.eval(`localStorage.getItem('tf_wizard_center') || ''`);
  ok('W1.CREATE', '页面点击创建中心与工厂（唯一池/首授权）', clickedCreate && createdOk && !!factoryId && !!centerId,
    `clicked=${clickedCreate} createdText=${createdOk} centerId=${centerId} factoryId=${factoryId} parsedCenter=${mCenter?.[1] || ''}`);
  evidence.data.centerId = centerId; evidence.data.factoryId = factoryId;
  await shot('02-step1-created.png');
  await grantNewFactoryRoles(factoryId, centerId);
  const clickedSave1 = await clickButton('保存草稿并进入下一步');
  const entered2 = clickedSave1 && await waitText('第 2 步 · 节点交付', 8000);
  const draftId = await cdp.eval(`localStorage.getItem('tf_wizard_draft') || ''`);
  const handoff2 = await currentHandoff();
  ok('W1.SAVE', '保存草稿并进入第 2 步（草稿保存 factoryId+draftId）', clickedSave1 && entered2 && !!draftId,
    `clicked=${clickedSave1} entered=${entered2} draftId=${draftId} step=${await activeStep()}`);
  ok('W1.HANDOFF_LINK', '第 2 步待办链接包含工厂、草稿与目标步骤', handoff2.includes('draftId=') && handoff2.includes('factoryId=') && handoff2.includes('step=node_delivery'),
    `href=${handoff2}`);
  evidence.data.draftId = draftId;
  await shot('03-step2-node-delivery.png');

  /* ========== 第 2 步：节点交付（换角色：计划员通过待办链接接手） ========== */
  ready = await gotoAs(TOK.planner, handoff2, '第 2 步 · 节点交付');
  const plannerStep = await activeStep();
  const plannerBody = await bodyText();
  const restoredDraftId = await cdp.eval(`localStorage.getItem('tf_wizard_draft') || ''`);
  ok('W2.HANDOFF', '跨角色待办链接移交：计划员打开链接恢复第 2 步草稿', ready && plannerStep === 'node_delivery' && plannerBody.includes('第 2 步 · 节点交付') && restoredDraftId === draftId,
    `ready=${ready} step=${plannerStep} draft=${restoredDraftId} expectedDraft=${draftId}`);
  await fill('交付批次号', 'DLV-W-001');
  await fill('节点数', '2');
  await fill('单节点卡数', '8');
  await clickedButton('提交交付并验收节点');
  async function clickedButton(text) {
    const c = await clickButton(text);
    if (!c) throw new Error(`无法点击按钮：${text}`);
  }
  const entered3 = await waitText('第 3 步 · 接管与环境', 12000);
  const text2 = await bodyText();
  const nodeMatch = text2.match(/本次投建节点：\s*(node-[a-z0-9-]+(?:、node-[a-z0-9-]+)*)/);
  const draft2 = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.planner);
  const nodeIds = draft2.json?.draft?.nodeIds || [];
  const deviceIds = draft2.json?.draft?.deviceIds || [];
  ok('W2.SUBMIT', '页面提交交付批次并验收 2 台节点（8 卡/台）', entered3 && nodeIds.length === 2 && deviceIds.length === 16,
    `entered=${entered3} nodes=${nodeIds.length} devices=${deviceIds.length} uiNodes=${nodeMatch?.[1] || ''}`);
  evidence.data.nodeIds = nodeIds; evidence.data.deviceIds = deviceIds;
  const handoff3 = await currentHandoff();
  await shot('04-step3-takeover.png');

  /* ========== 第 3 步：接管与环境（换角色：节点运维） ========== */
  ready = await gotoAs(TOK.ops, handoff3, '第 3 步 · 接管与环境');
  ok('W3.HANDOFF', '跨角色待办链接移交：节点运维打开链接恢复第 3 步', ready && await activeStep() === 'takeover_env',
    `ready=${ready} step=${await activeStep()}`);
  await fill('驱动版本', '550.54.07');
  await fill('运行时版本', 'cuda-12.4');
  await clickedButton('完成接管、Agent 注册与自检');
  const entered4 = await waitText('第 4 步 · 集群与分组', 12000);
  const draft3 = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.ops);
  const prog3 = draft3.json?.draft?.progress || {};
  ok('W3.SUBMIT', '页面完成接管、Agent 注册与自检（凭据仅引用别名）', entered4 && (prog3.selfCheck === 'passed') && (prog3.onboardedAgents || '').split(',').filter(Boolean).length === 2,
    `entered=${entered4} selfCheck=${prog3.selfCheck} agents=${prog3.onboardedAgents || ''} driver=${prog3.driverVersion || ''}`);
  const handoff4 = await currentHandoff();
  await shot('05-step4-cluster-groups.png');
  // 接管读面：节点健康且已纳管
  const takeover = await api('GET', `/api/v2/nodes/${encodeURIComponent(nodeIds[0])}/takeover`, TOK.ops);
  ok('W3.TAKEOVER_READ', '节点接管读面显示已纳管且健康（无凭据泄漏）', takeover.status === 200 && takeover.json?.state === 'managed' && takeover.json?.health === 'healthy' && !JSON.stringify(takeover.json).toLowerCase().includes('password'),
    `status=${takeover.status} state=${takeover.json?.state} health=${takeover.json?.health} certRef=${takeover.json?.binding?.certRef || ''}`);

  /* ========== 第 4 步：集群与分组（节点运维继续） ========== */
  ready = await gotoAs(TOK.ops, handoff4, '第 4 步 · 集群与分组');
  await fill('集群名称', 'w-prod-cluster');
  await fill('资源组名称', '推理资源组');
  await clickedButton('创建集群、资源组并分配空卡');
  const entered5 = await waitText('第 5 步 · 模型与产线', 15000);
  const draft4 = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.ops);
  const prog4 = draft4.json?.draft?.progress || {};
  const groupDevices = (prog4.groupDevices || '').split(',').filter(Boolean);
  ok('W4.SUBMIT', '页面创建集群（就绪）与资源组并分配空卡', entered5 && prog4.clusterStatus === 'ready' && groupDevices.length > 0,
    `entered=${entered5} clusterStatus=${prog4.clusterStatus} assignedCards=${prog4.assignedCards || 0} devices=${groupDevices.length}`);
  evidence.data.clusterId = draft4.json?.draft?.clusterId || '';
  evidence.data.groupId = draft4.json?.draft?.groupId || '';
  const handoff5 = await currentHandoff();
  await shot('06-step5-model-line.png');

  /* ========== 第 5 步：模型与产线（换角色：产线工程师） ========== */
  ready = await gotoAs(TOK.line, handoff5, '第 5 步 · 模型与产线');
  ok('W5.HANDOFF', '跨角色待办链接移交：产线工程师打开链接恢复第 5 步', ready && await activeStep() === 'model_line',
    `ready=${ready} step=${await activeStep()}`);
  await fill('模型标识', 'tf-general');
  await fill('产线名称', '首条推理产线');
  await clickedButton('创建产线并完成联合验收');
  const entered6 = await waitText('第 6 步 · 服务上线', 20000);
  const draft5 = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.line);
  const d5 = draft5.json?.draft || {};
  ok('W5.SUBMIT', '页面完成配方/基线/产线/联合验收并登记认证产能窗口',
    entered6 && !!d5.recipeId && !!d5.baselineId && !!d5.lineId && !!d5.lineRevisionId && !!d5.placementId && d5.progress?.baselineStatus === 'certified' && d5.progress?.lineStatus === 'serving',
    `entered=${entered6} recipe=${d5.recipeId || ''} baseline=${d5.baselineId || ''} line=${d5.lineId || ''} placement=${d5.placementId || ''} endpoint=${d5.progress?.endpointId || ''}`);
  evidence.data.lineId = d5.lineId || '';
  evidence.data.lineRevisionId = d5.lineRevisionId || '';
  evidence.data.recipeId = d5.recipeId || '';
  evidence.data.baselineId = d5.baselineId || '';
  evidence.data.placementId = d5.placementId || '';
  const handoff6 = await currentHandoff();
  await shot('07-step6-service-online.png');

  /* ========== 第 6 步：服务上线（换角色：商务） ========== */
  ready = await gotoAs(TOK.comm, handoff6, '第 6 步 · 服务上线');
  ok('W6.HANDOFF', '跨角色待办链接移交：商务打开链接恢复第 6 步（不改侧栏导航）', ready && await activeStep() === 'service_online',
    `ready=${ready} step=${await activeStep()}`);
  const navGroupsForCommerce = await cdp.eval(`[...document.querySelectorAll('.side-nav .nav-top .tx')].map(x => (x.textContent || '').trim())`);
  ok('W6.HANDOFF_PAGE', '商务通过待办链接直达第 6 步且侧栏无空组/白屏', ready && (await activeStep()) === 'service_online' && Array.isArray(navGroupsForCommerce) && navGroupsForCommerce.length > 0 && !(await bodyText()).includes('当前权限无法访问此页面'),
    `step=${await activeStep()} commercialNav=${JSON.stringify(navGroupsForCommerce)}`);
  await fill('测试提示词', '请简要说明本次首笔调用的结果');
  await clickedButton('保存并发布服务接入');
  const svcPublished = await waitText('服务绑定', 15000);
  const draft6a = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.comm);
  const prog6a = draft6a.json?.draft?.progress || {};
  ok('W6.PUBLISH', '页面发布服务接入、探测通过并发布路由版本', svcPublished && prog6a.servicePublished === 'yes' && !!draft6a.json?.draft?.bindingId && !!prog6a.policyVersion,
    `published=${svcPublished} binding=${draft6a.json?.draft?.bindingId || ''} policy=${prog6a.policyVersion || ''} endpoint=${prog6a.endpointId || ''}`);
  await shot('08-step6-service-published.png');

  // 最后一步失败场景：未开通权益时直接首笔调用 → 阻断，保留已验收产线，不自动创建正式合同
  await clickedButton('发起首笔测试调用');
  const failSeen = await waitText('未自动创建正式合同', 10000);
  const failText = await bodyText();
  const contractsBefore = await api('GET', '/api/v2/contracts?limit=20', TOK.comm);
  const lineAfterFail = await api('GET', `/api/v2/lines/${encodeURIComponent(evidence.data.lineId)}`, TOK.line);
  ok('W6.FAIL_PRESERVES', '最后一步失败：首笔试调用被阻断、保留已验收产线与发布结果、不自动创建正式合同',
    failSeen && failText.includes('已验收产线与已发布服务保留') && (contractsBefore.json?.items || []).length === 0 && lineAfterFail.status === 200 && lineAfterFail.json?.line?.status === 'serving',
    `blockerShown=${failSeen} contracts=${(contractsBefore.json?.items || []).length} lineStatus=${lineAfterFail.json?.line?.status} errorSnippet=${failText.match(/首笔测试调用失败[^。]*。?/)?.[0]?.slice(0, 120) || ''}`);
  await shot('09-step6-laststep-blocked.png');

  // 明确由商务开通有效权益合同（不自动创建）
  const ledgerBefore = await api('GET', `/api/v2/capacity/ledgers?lineId=${encodeURIComponent(evidence.data.lineId)}&limit=10`, TOK.comm);
  await clickedButton('创建并开通权益合同');
  const contractSeen = await waitText('权益合同与产能台账变化', 15000);
  const textContract = await bodyText();
  const contractRows = await cdp.eval(`[...document.querySelectorAll('table.tbl tbody tr')].length`);
  const draft6b = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.comm);
  const prog6b = draft6b.json?.draft?.progress || {};
  const ledgerAfter = await api('GET', `/api/v2/capacity/ledgers?lineId=${encodeURIComponent(evidence.data.lineId)}&limit=10`, TOK.comm);
  const beforeIn = Number((ledgerBefore.json?.items || [])[0]?.reservedInputTps || 0);
  const afterIn = Number((ledgerAfter.json?.items || [])[0]?.reservedInputTps || 0);
  ok('W6.CONTRACT', '页面创建并开通有效权益合同（权益生效 + 产能台账锁定变化）',
    contractSeen && prog6b.contractActive === 'yes' && !!draft6b.json?.draft?.contractId && Number(prog6b.entitlements || 0) >= 1 && afterIn > beforeIn && textContract.includes('剩余可售'),
    `contractSeen=${contractSeen} contract=${draft6b.json?.draft?.contractId || ''} entitlements=${prog6b.entitlements || 0} reservations=${prog6b.reservations || ''} ledgerBeforeIn=${beforeIn} ledgerAfterIn=${afterIn} ledgerSellableIn=${prog6b.ledgerSellableIn || ''}`);
  evidence.data.contractId = draft6b.json?.draft?.contractId || '';
  evidence.data.ledger = { before: ledgerBefore.json?.items || [], after: ledgerAfter.json?.items || [] };
  await cdp.eval(`(() => { const c = [...document.querySelectorAll('.card')].find(x => (x.innerText || '').includes('权益合同与产能台账变化')); c?.scrollIntoView({ block: 'center' }); })()`);
  await sleep(250);
  await shot('10-step6-contract-ledger.png');

  // 首笔测试调用成功 + trace/用量/费用成本
  await clickedButton('发起首笔测试调用');
  await waitText('首笔测试调用结果', 15000);
  const traceId = (await cdp.eval(`document.querySelector('[data-wizard-trace]')?.getAttribute('data-wizard-trace') || ''`)) || '';
  const callText = await bodyText();
  const draft6c = await api('GET', `/api/v2/build-drafts/${encodeURIComponent(draftId)}?factoryId=${encodeURIComponent(factoryId)}`, TOK.comm);
  const d6c = draft6c.json?.draft || {};
  const traceResp = traceId ? await api('GET', `/api/v2/requests/${encodeURIComponent(traceId)}/trace`, TOK.comm) : null;
  const usageResp = traceId ? await api('GET', `/api/v2/usage?requestId=${encodeURIComponent(traceId)}`, TOK.comm) : null;
  const chargesResp = traceId ? await api('GET', `/api/v2/charges?requestId=${encodeURIComponent(traceId)}`, TOK.comm) : null;
  const chargeAmt = chargesResp?.json?.items?.[0]?.amount;
  const usageRow = usageResp?.json?.items?.[0];
  const attemptLive = traceResp?.json?.attempts?.length || 0;
  ok('W6.FIRST_CALL', '首笔测试调用成功并展示 traceId、路由/尝试、用量、费用/成本与产能台账变化',
    !!traceId && d6c.traceId === traceId && (d6c.completedSteps || []).includes('service_online') && traceResp?.status === 200 && attemptLive >= 1 && !!usageRow && Number(usageRow.inputTokens) > 0 && !!chargeAmt && (Number(chargeAmt) > 0 || chargeAmt !== '0') && callText.includes('首笔追踪号') && callText.includes('费用 / 成本') && callText.includes('锁定后'),
    `traceId=${traceId} draftTrace=${d6c.traceId || ''} route=${traceResp?.json?.decision?.chosenGroup || ''} policy=${traceResp?.json?.decision?.policyVersion || ''} attempts=${attemptLive} usage=${usageRow?.inputTokens || 0}/${usageRow?.outputTokens || 0} charge=${chargeAmt || ''} completed=${JSON.stringify(d6c.completedSteps || [])}`);
  evidence.data.traceId = traceId;
  evidence.data.trace = traceResp?.json || null;
  evidence.data.usage = usageResp?.json?.items || [];
  evidence.data.charges = chargesResp?.json?.items || [];
  await cdp.eval(`document.querySelector('[data-wizard-trace]')?.closest('.card')?.scrollIntoView({ block: 'center' })`);
  await sleep(250);
  await shot('11-step6-first-call.png');

  // 刷新恢复：按工厂+草稿深链刷新后恢复第 6 步与首笔追踪结果
  ready = await reloadAsCurrent('投建向导');
  await waitText('首笔测试调用结果', 8000);
  const traceAfterReload = (await cdp.eval(`document.querySelector('[data-wizard-trace]')?.getAttribute('data-wizard-trace') || ''`)) || '';
  ok('W6.RELOAD', '刷新页面后按工厂与草稿恢复第 6 步并读回首笔结果', ready && await activeStep() === 'service_online' && traceAfterReload === traceId,
    `ready=${ready} step=${await activeStep()} traceAfterReload=${traceAfterReload} expected=${traceId}`);
  await cdp.eval(`document.querySelector('[data-wizard-trace]')?.closest('.card')?.scrollIntoView({ block: 'center' })`);
  await sleep(250);
  await shot('12-step6-after-reload.png');

  // 撤权阻断：撤销商务的绑定发布权限后再次点击发布，页面按权限阻断且提示移交
  const gBind = grantIds['w-comm|binding.manage|factory-default'];
  let revokeOk = false;
  if (gBind?.id) {
    const rv = await api('DELETE', `/api/v2/role-grants/${encodeURIComponent(gBind.id)}`, ADMIN_TOKEN,
      { reason: '投建向导验收：撤权后越权阻断验证' },
      { idem: idem('revoke-bind'), ifMatch: gBind.revision });
    revokeOk = rv.status === 200;
  }
  await clickedButton('保存并发布服务接入');
  const unauthorizedSeen = await waitText('当前账号无权执行该操作', 10000);
  const deniedWrite = await api('GET', `/api/v2/service-bindings?serviceId=svc-infer`, TOK.comm);
  ok('W6.REVOKE', '中途撤权后写操作被阻断并提示按待办链接移交', revokeOk && unauthorizedSeen && deniedWrite.status !== 500,
    `revokeOk=${revokeOk} blockerShown=${unauthorizedSeen} bindingsReadStatus=${deniedWrite.status}`);
  await shot('13-step6-revoked-blocked.png');

  // 无授权角色直达/待办链接被拒（白屏/越权不可）
  ready = await gotoAs(TOK.stranger, `/compute/build?factoryId=${encodeURIComponent(factoryId)}&draftId=${encodeURIComponent(draftId)}&step=service_online`, '当前权限无法访问此页面');
  const strangerText = await bodyText();
  ok('W6.STRANGER', '无授权角色打开投建向导待办链接被拒（无白屏/越权）', ready && strangerText.includes('当前权限无法访问此页面') && !strangerText.includes('第 6 步 · 服务上线'),
    `ready=${ready} denied=${strangerText.includes('当前权限无法访问此页面')} text=${strangerText.slice(0, 90)}`);
  await shot('14-stranger-denied.png');

  /* ========== V21-26 窄屏差异复核（真实 Chrome） ========== */
  await gotoAs(ADMIN_TOKEN, '/compute/centers', '算力中心');
  await sleep(300);
  let t1440 = await bodyText();
  ok('VP.1440.CONTENT', '1440 宽 /compute/centers main 内容可渲染', t1440.includes('算力中心') && t1440.length > 100, `bodyLen=${t1440.length}`);
  await shot('15-viewport-1440-centers.png');

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 1024, deviceScaleFactor: 1, mobile: false });
  await gotoAs(ADMIN_TOKEN, '/compute/centers', '算力中心');
  await sleep(350);
  const d768 = await cdp.eval(`({ innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, textLen: (document.querySelector('main,.content')?.innerText || '').trim().length, mainText: (document.querySelector('main,.content')?.innerText || '').trim().slice(0, 120) })`);
  ok('VP.768', '768 宽 /compute/centers main.content 文本可读且无横向溢出（修复复核）', d768.docW <= 768 + 1 && d768.bodyW <= 768 + 1 && d768.textLen > 60 && d768.mainText.includes('算力中心'),
    JSON.stringify(d768));
  evidence.checks.viewport768 = d768;
  await shot('16-viewport-768-centers.png');

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
  await gotoAs(ADMIN_TOKEN, '/overview');
  await sleep(300);
  const d360 = await cdp.eval(`({ innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, mobileBtn: !!document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]'), textLen: (document.querySelector('main,.content')?.innerText || '').trim().length })`);
  ok('VP.360', '360 宽 /overview 可渲染、无横向溢出、移动导航按钮可见', d360.docW <= 361 && d360.bodyW <= 361 && d360.mobileBtn && d360.textLen > 60,
    JSON.stringify(d360));
  // 打开抽屉并点击导航项
  await cdp.eval(`document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]')?.click()`);
  await sleep(350);
  const drawerOpen = await cdp.eval(`(() => { const s = document.querySelector('aside.side'); return { open: !!s?.classList.contains('mobile-open'), mask: !!document.querySelector('.side-mask') }; })()`);
  await shot('17-viewport-360-drawer.png');
  await cdp.eval(`(() => {
    const side = document.querySelector('.side-nav');
    const parent = [...side.querySelectorAll('.nav-parent')].find(x => (x.querySelector('.tx')?.textContent || '').trim() === '算力管理');
    if (parent && parent.getAttribute('aria-expanded') === 'false') parent.click();
  })()`);
  await sleep(250);
  const clickedNav = await cdp.eval(`(() => {
    const side = document.querySelector('.side-nav');
    const b = [...side.querySelectorAll('.nav-child')].find(x => (x.querySelector('.tx')?.textContent || '').trim() === '算力中心');
    if (!b) return false; b.click(); return true;
  })()`);
  await waitText('算力中心', 5000);
  await sleep(300);
  const navAfter = await cdp.eval(`({ pathname: location.pathname, textLen: (document.querySelector('main,.content')?.innerText || '').trim().length, menuClosed: !document.querySelector('aside.side')?.classList.contains('mobile-open') })`);
  ok('VP.360.DRAWER_NAV', '360 抽屉展开后点击「算力中心」成功跳转 /compute/centers（修复复核）', drawerOpen.open && drawerOpen.mask && clickedNav && navAfter.pathname === '/compute/centers' && navAfter.textLen > 60,
    `drawer=${JSON.stringify(drawerOpen)} clicked=${clickedNav} after=${JSON.stringify(navAfter)}`);
  evidence.checks.viewport360DrawerNav = { drawerOpen, clickedNav, navAfter };
  await shot('17b-viewport-360-drawer-nav.png');

  // 侧栏键盘/滚轮/焦点滚动：/compute/centers 下「算力管理」已展开，抽屉内容溢出可滚动
  await cdp.eval(`document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]')?.click()`);
  await sleep(350);
  let navMetrics = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); const r = n.getBoundingClientRect(); return { scrollH: n.scrollHeight, clientH: n.clientHeight, scrollable: n.scrollHeight > n.clientHeight + 4, cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2), open: !!document.querySelector('aside.side')?.classList.contains('mobile-open') }; })()`);
  if (!navMetrics.scrollable) {
    // 若该展开态仍恰好一屏，则压缩视口高度验证滚动能力（宽度保持 360）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 420, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    navMetrics = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); const r = n.getBoundingClientRect(); return { scrollH: n.scrollHeight, clientH: n.clientHeight, scrollable: n.scrollHeight > n.clientHeight + 4, cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2), open: !!document.querySelector('aside.side')?.classList.contains('mobile-open'), heightAdjusted: 420 }; })()`);
  }
  let keyboardPass = false, wheelPass = false, kbDetail = {}, wheelDetail = {};
  if (navMetrics.scrollable) {
    await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); n.scrollTop = 0; const f = n.querySelector('.nav-item'); f && f.focus(); })()`);
    for (let i = 0; i < 12; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await sleep(25);
    }
    kbDetail = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); const ae = document.activeElement; return { scrollTop: n.scrollTop, focusInside: !!ae?.closest('.side-nav') }; })()`);
    keyboardPass = kbDetail.scrollTop > 0 && kbDetail.focusInside;
    await cdp.eval(`(() => { document.activeElement?.blur?.(); document.querySelector('.side-nav').scrollTop = 0; })()`);
    await sleep(200);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: navMetrics.cx, y: navMetrics.cy, button: 'none', buttons: 0 });
    await sleep(60);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: navMetrics.cx, y: navMetrics.cy, deltaX: 0, deltaY: 260, button: 'none', buttons: 0 });
    await sleep(450);
    wheelDetail = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); return { scrollTop: n.scrollTop }; })()`);
    wheelPass = wheelDetail.scrollTop > 0;
  } else {
    skip('VP.SCROLL_BOUNDARY', '360 抽屉侧栏键盘/滚轮滚动', `一屏内容无需滚动：scrollHeight=${navMetrics.scrollH} clientHeight=${navMetrics.clientH}（边界记录，不虚报为已滚动）`);
    wheelDetail = { note: 'one-screen content: no overflow to scroll (boundary)' };
  }
  ok('VP.KEYBOARD_WHEEL_SCROLL', '侧栏键盘 ArrowDown 滚动/焦点保持 + 滚轮滚动（内容溢出可滚动时）', keyboardPass && wheelPass,
    `metrics=${JSON.stringify(navMetrics)} keyboard=${JSON.stringify(kbDetail)} wheel=${JSON.stringify(wheelDetail)}`);
  evidence.checks.sidebarScroll = { metrics: navMetrics, keyboard: kbDetail, wheel: wheelDetail };
  await shot('18-viewport-360-scroll.png');
  // 记录一屏无溢出的 360x800 边界（不虚报为已滚动）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
  await gotoAs(ADMIN_TOKEN, '/overview');
  await sleep(300);
  const boundary = await cdp.eval(`(() => { const n = document.querySelector('.side-nav'); return { scrollH: n.scrollHeight, clientH: n.clientHeight, scrollable: n.scrollHeight > n.clientHeight + 4 }; })()`);
  evidence.checks.sidebarScroll360x800Boundary = { ...boundary, note: 'overview collapsed groups fit one screen: no overflow to scroll (boundary)' };
  skip('VP.SCROLL_360x800_BOUNDARY', '360x800 一屏无滚动边界', `scrollHeight=${boundary.scrollH} clientHeight=${boundary.clientH}; 溢出场景已在 360 抽屉展开态验证键盘/滚轮滚动`);

  // 结束时重置视口
  await cdp.send('Emulation.clearDeviceMetricsOverride');
}

/* ---------------- 结果落盘 ---------------- */
let exitCode = 0;
try {
  await main();
} catch (e) {
  exitCode = 2;
  const msg = (e && e.stack) || String(e);
  console.error('W 浏览器验收异常:', msg);
  failures.push({ id: 'FATAL', name: '执行异常', detail: msg.slice(0, 1000) });
  ok('W.FATAL', '执行异常', false, msg.slice(0, 400));
  try { if (cdp) await shot('99-fatal.png'); } catch {}
} finally {
  const pass = R.filter(r => r.pass).length;
  const fail = R.filter(r => !r.pass).length;
  const out = {
    generatedAt: new Date().toISOString(),
    env: {
      base: BASE, node: process.version, platform: process.platform, arch: process.arch,
      chrome: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      emptyStore: true, dataFile: process.env.W_DATA_DIR || '', isolated: true,
    },
    fixture: '空库隔离 server（临时 DATA_FILE/OBJECT_DIR，无业务预置）+ 真实授权 API 创建角色成员/授权（访问配置仅身份数据）',
    label: '页面点击 + HTTP 调用（D4，真实 headless Chrome）',
    summary: { total: R.length, pass, fail, skip: skips.length },
    results: R,
    failures,
    skips,
    evidence: {
      ...evidence,
      traceId: evidence.data.traceId || null,
      draftId: evidence.data.draftId || null,
      network: (cdp?.network || [])
        .filter((n) => n.url.includes('/api/'))
        .map((n) => ({ path: n.url.replace(BASE, ''), status: n.status }))
        .slice(-300),
    },
    shots: evidence.screenshots,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`\n结果: ${pass}/${R.length} 通过, ${fail} 失败, ${skips.length} 跳过；证据 ${OUT}`);
  if (fail > 0 && exitCode === 0) exitCode = 1;
  try { if (CHROME?.proc) CHROME.proc.kill(); } catch {}
  process.exit(exitCode);
}
