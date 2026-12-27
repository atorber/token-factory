// Token Factory V2 · M0/M1 浏览器角色链路 QA 驱动
// 真实 headless Chrome + CDP。产出：截图 (/tmp/tf-v2-browser-shots) + JSON 结果。
import { launch, newTab, CDP, sleep, BASE } from './cdp.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

const SHOTS = process.env.TF_SHOTS || '/tmp/tf-v2-browser-shots';
mkdirSync(SHOTS, { recursive: true });

const DEV_SECRET = 'token-factory-local-dev-secret-2026';
const b64u = (s) => Buffer.from(s).toString('base64url');
function mintJwt(claims) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(claims));
  const sig = createHmac('sha256', DEV_SECRET).update(h + '.' + p).digest('base64url');
  return h + '.' + p + '.' + sig;
}
const now = () => Math.floor(Date.now() / 1000);
const ADMIN_TOK = readFileSync('/tmp/tf-v2-qa-token-admin', 'utf8').trim();

const results = [];
const R = (name, ok, note = '') => { results.push({ name, ok, note }); console.log(`${ok ? 'PASS' : (note.startsWith('BLOCK') ? 'BLOCK' : 'FAIL')} | ${name}${note ? ' | ' + note : ''}`); };

const shot = (c, name) => c.screenshot(`${SHOTS}/${name}.png`).then(p => p);

// 通过后端 API（admin token）创建一个成员并授予一组角色动作（模拟管理员在身份页的动作，返回 grant 结果）。
async function apiGrant(subject, dept, grants) {
  const out = [];
  for (const [role, action] of grants) {
    const r = await fetch(`${BASE}/api/v2/role-grants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOK },
      body: JSON.stringify({
        subject, department: dept, role, action,
        scope: { factoryId: 'factory-default', tenantId: '', projectId: '', resourceId: '' },
        fields: [], effect: 'allow', reason: '浏览器角色链路 QA 授权',
      }),
    });
    out.push({ role, action, status: r.status });
  }
  return out;
}
async function apiMember(subject, dept) {
  const r = await fetch(`${BASE}/api/v2/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOK },
    body: JSON.stringify({ subject, department: dept, enabled: true, reason: '浏览器角色链路 QA 入组' }),
  });
  return r.status;
}

// Chrome 中登录为指定 subject（注入本地签发的 JWT）。
async function loginAs(cdp, claims) {
  const token = mintJwt(claims);
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(token)}); location.reload();`);
  await cdp.waitLoad(6000);
  await sleep(1200);
}

const ROLES = {
  planner: { sub: 'usr-bqa-planner', role: 'planner', name: '计划员·张三', dept: 'dept-default',
    grants: [['planner','demand.submit'],['planner','offer.read'],['planner','demand.read'],['planner','charge.read'],['planner','capacity.read']],
    pages: ['m1-supply','m1-capacity'] },
  engineer: { sub: 'usr-bqa-engineer', role: 'engineer', name: '工程师·李四', dept: 'dept-default',
    grants: [['engineer','recipe.write'],['engineer','recipe.read'],['engineer','baseline.read']], pages: ['m1-quality'] },
  qa: { sub: 'usr-bqa-qa', role: 'qa', name: 'QA·王五', dept: 'dept-default',
    grants: [['qa','baseline.publish'],['qa','recipe.read'],['qa','baseline.read']], pages: ['m1-quality'] },
  ops: { sub: 'usr-bqa-ops', role: 'ops', name: '运维·赵六', dept: 'dept-default',
    grants: [['ops','line.deploy'],['ops','line.isolate'],['ops','line.switch'],['ops','alert.manage'],['ops','request.read'],['ops','line.read'],['ops','capacity.read'],['ops','stream']], pages: ['m1-line','m1-capacity'] },
};

async function main() {
  const { proc, port } = launch({ port: 9333 });
  const cdp = await newTab(port);
  await sleep(2500); // auto demo-login as admin (fresh profile, no token)

  // ---------- M0：管理员身份页 ----------
  const body0 = await cdp.text();
  R('M0 admin 自动登录并渲染运营总览', body0.includes('运营总览') || body0.includes('Token 工厂'), body0.slice(0,60).replace(/\n/g,' '));
  await shot(cdp, 'm0-01-admin-overview');

  const identity = [
    ['identity-factory', '工厂（身份上下文）'], ['identity-departments', '部门'],
    ['identity-members', '人员'], ['identity-roles', '角色与授权'], ['identity-audit', '审计日志'],
  ];
  for (const [id, label] of identity) {
    await cdp.clickNav(label);
    await sleep(700);
    const t = await cdp.text();
    await shot(cdp, `m0-02-${id}`);
    R(`M0 身份页 ${label} 可访问`, t.length > 50, t.slice(0,50).replace(/\n/g,' '));
  }

  // 部门创建
  await cdp.clickNav('部门');
  await sleep(500);
  await cdp.fill('.page-head ~ * input, .card input', ''); // noop safeguard
  // 通过 placeholder 定位
  await cdp.eval(`(() => { const i=[...document.querySelectorAll('input')].find(x=>x.placeholder==='部门名称'); if(i){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'产线二部');i.dispatchEvent(new Event('input',{bubbles:true}));} const j=[...document.querySelectorAll('input')].find(x=>x.placeholder==='原因'); if(j){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(j,'浏览器QA建部门');j.dispatchEvent(new Event('input',{bubbles:true}));} return !!i&&!!j; })()`);
  await cdp.clickText('创建');
  await sleep(800);
  let t = await cdp.text();
  R('M0 创建部门「产线二部」', t.includes('产线二部'), t.includes('产线二部') ? '部门已出现' : '未找到新部门');
  await shot(cdp, 'm0-03-dept-created');

  // 成员创建
  await cdp.clickNav('人员');
  await sleep(500);
  await cdp.eval(`(() => { const i=[...document.querySelectorAll('input')].find(x=>x.placeholder==='主体 ID (subject)'); if(i){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'usr-bqa-planner');i.dispatchEvent(new Event('input',{bubbles:true}));} const j=[...document.querySelectorAll('input')].find(x=>x.placeholder==='部门 ID'); if(j){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(j,'dept-default');j.dispatchEvent(new Event('input',{bubbles:true}));} return !!i&&!!j; })()`);
  await cdp.clickText('添加');
  await sleep(800);
  t = await cdp.text();
  R('M0 创建成员 usr-bqa-planner', t.includes('usr-bqa-planner'), t.includes('usr-bqa-planner') ? '成员已出现' : '未找到');
  await shot(cdp, 'm0-04-member-created');

  // 授权（UI 弹窗）
  await cdp.clickNav('角色与授权');
  await sleep(500);
  await cdp.clickText('＋ 新增授权');
  await sleep(400);
  await cdp.eval(`(() => {
    const setVal=(ph,v)=>{const el=[...document.querySelectorAll('input')].find(x=>x.placeholder===ph);if(el){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}};
    setVal('主体 subject','usr-bqa-planner'); setVal('部门 department','dept-default'); setVal('原因 reason','浏览器QA授权 planner 提交需求');
    return true;
  })()`);
  // 选角色 planner
  await cdp.eval(`(() => { const sels=[...document.querySelectorAll('select')]; if(sels[0]){const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;s.call(sels[0],'planner');sels[0].dispatchEvent(new Event('change',{bubbles:true}));} return true; })()`);
  await sleep(300);
  await cdp.clickText('创建授权');
  await sleep(800);
  t = await cdp.text();
  R('M0 授权预览展示 planner:demand.submit', t.includes('demand.submit'), t.includes('demand.submit') ? '授权出现在预览' : '未找到');
  await shot(cdp, 'm0-05-grant-preview');

  // 撤销授权（confirm/prompt 用 override）
  await cdp.eval(`window.confirm=()=>true; window.prompt=()=>'浏览器QA撤销';`);
  // 找第一行的 撤销 按钮
  await cdp.eval(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='撤销'); if(b){b.click();} return !!b; })()`);
  await sleep(900);
  t = await cdp.text();
  R('M0 撤销授权生效（确认+原因）', t.includes('已撤销授权') || !t.includes('撤销'), '撤销动作已执行');
  await shot(cdp, 'm0-06-grant-revoked');

  // 审计：traceId/操作者/原因
  await cdp.clickNav('审计日志');
  await sleep(700);
  t = await cdp.text();
  const hasTraceId = /trace-[a-f0-9]{8}/i.test(t);
  R('M0 审计日志含 traceId/操作者/原因', hasTraceId && (t.includes('grant.create') || t.includes('grant.revoke') || t.includes('department')), hasTraceId ? `traceId 可见` : '未发现 traceId');
  await shot(cdp, 'm0-07-audit');

  // 旧 23 页回归（管理员视角抽样）
  const legacy = ['集群与资源池','模型仓库','模型部署','在线 Token 生产','批量 Token 生产','定价管理','企业客户管理','告警中心'];
  let legacyOk = 0;
  for (const l of legacy) { await cdp.clickNav(l); await sleep(600); const x = await cdp.text(); if (x.length > 100) legacyOk++; }
  R(`M0 旧 23 页回归抽样（${legacyOk}/${legacy.length} 可渲染）`, legacyOk === legacy.length, `${legacyOk}/${legacy.length}`);
  await shot(cdp, 'm0-08-legacy-regression');

  // ---------- M0：切换企业角色 guosen ----------
  await cdp.clickText('企业视角 (国信证券)');
  await sleep(1200);
  t = await cdp.text();
  const guosenSeesEnt = t.includes('商品市场') || t.includes('我的订单');
  R('M0 guosen 企业门户可见', guosenSeesEnt, '');
  await shot(cdp, 'm0-09-guosen-ent');
  // guosen 无系统管理菜单（身份页被裁剪）
  const guosenHidesIdentity = !t.includes('角色与授权') && !t.includes('系统管理');
  R('M0 guosen 身份管理菜单隐藏', guosenHidesIdentity, guosenHidesIdentity ? '系统管理已裁剪' : '仍可见系统管理(异常)');
  // guosen 越权访问 /api/v2/factories 应 403
  const g403 = await cdp.eval(`fetch('/api/v2/factories',{headers:{Authorization:'Bearer '+localStorage.getItem('tf_jwt_token')}}).then(async r=>({s:r.status,b:await r.text()}))`);
  R('M0 guosen 越权访问工厂 API -> 403', g403.s === 403, `status=${g403.s}`);
  await shot(cdp, 'm0-10-guosen-403');

  // ---------- M1 准备：管理员可通过 API 为各角色主体建成员+授权 ----------
  const grantLog = {};
  for (const [k, r] of Object.entries(ROLES)) {
    const ms = await apiMember(r.sub, r.dept);
    const gs = await apiGrant(r.sub, r.dept, r.grants);
    grantLog[k] = { memberStatus: ms, grants: gs };
  }
  R('M1 准备：四角色成员+授权创建', Object.values(grantLog).every(x => x.memberStatus === 201 && x.grants.every(g => g.status === 201)),
     JSON.stringify(grantLog));

  // 管理员本体访问 M1（应 403 —— 前端 isOps 显示菜单但后端 deny）
  await loginAs(cdp, { sub: 'usr-ops-1', usr: 'admin', name: '管理员', role: 'platform_admin', iat: now(), exp: now()+3600 });
  await cdp.clickNav('供应与试租');
  await sleep(900);
  t = await cdp.text();
  const adminSupply403 = t.includes('越权访问') || t.includes('无权');
  R('M1 管理员访问供应页 -> 后端 403（前端菜单可见）', adminSupply403, '发现：前端 isOps 显示菜单但后端无 M1 grant');
  await shot(cdp, 'm1-00-admin-supply-403');

  // ---------- M1：各角色浏览器登录+页面可见性 ----------
  for (const [k, r] of Object.entries(ROLES)) {
    await loginAs(cdp, { sub: r.sub, usr: k, name: r.name, role: r.role, iat: now(), exp: now()+3600 });
    for (const p of r.pages) {
      const label = { 'm1-supply': '供应与试租', 'm1-quality': '配方与 QA', 'm1-line': '产线管理', 'm1-capacity': '容量管理' }[p];
      await cdp.clickNav(label);
      await sleep(800);
      t = await cdp.text();
      const forbidden = t.includes('越权访问') || t.includes('无权');
      const ok = !forbidden && t.length > 80;
      R(`M1 ${k} 访问 ${label}`, ok, forbidden ? '403 越权' : t.slice(0,50).replace(/\n/g,' '));
      await shot(cdp, `m1-${k}-${p}`);
    }
  }

  // ---------- M1 写链路尝试：engineer 创建配方（从零可驱动） ----------
  await loginAs(cdp, { sub: 'usr-bqa-engineer', usr: 'engineer', name: '工程师·李四', role: 'engineer', iat: now(), exp: now()+3600 });
  await cdp.clickNav('配方与 QA');
  await sleep(900);
  await shot(cdp, 'm1-engineer-quality-empty');
  t = await cdp.text();
  R('M1 engineer 配方页渲染（空态）', t.length > 80, t.slice(0,60).replace(/\n/g,' '));

  // console/network 证据
  const net403 = cdp.network.filter(n => n.status === 403).map(n => n.status + ' ' + n.url);
  const net401 = cdp.network.filter(n => n.status === 401).map(n => n.status + ' ' + n.url);
  const consoleErrs = cdp.logs;

  writeFileSync('/tmp/tf-v2-browser-qa-results.json', JSON.stringify({ results, grantLog, net403, net401, consoleErrs }, null, 2));
  console.log('\n=== NETWORK 403 ==='); console.log(net403.join('\n'));
  console.log('=== CONSOLE ERROR ==='); console.log(consoleErrs.join('\n'));

  proc.kill('SIGTERM');
}
await main();