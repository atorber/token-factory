// V4 基础骨架冒烟：真实 headless Chrome（CDP），验证构建/路由/壳层/演示控制/自检/无后端请求。
// 运行：cd <repo> && TF_BASE=http://127.0.0.1:18390 node qa/v4/smoke-foundation.mjs
import { launch, newTab, sleep, BASE } from '../../web/tests/browser/cdp.mjs';

const port = Number(process.env.QA_PORT || 9437);
const results = [];
const pass = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 260) : ''}`);
};

const browser = launch({ port });
let cdp;
try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try {
      cdp = await newTab(port);
    } catch {
      await sleep(300);
    }
  }
  if (!cdp) throw new Error('CDP 启动失败');

  await cdp.navigate(`${BASE}/`);
  await sleep(900);
  pass('根路径 / 重定向到 /overview', (await cdp.eval('location.pathname')) === '/overview', await cdp.eval('location.pathname'));
  pass('window.__v4 钩子已挂载', (await cdp.eval('!!window.__v4 && typeof window.__v4.getState === "function" && typeof window.__v4SelfCheck === "function"')));
  pass('默认进入 ops 场景且工厂名显示', (await cdp.eval('window.__v4.getScenario()')) === 'ops' && (await cdp.eval('document.querySelector(\'[data-testid="factory-name"]\')?.innerText')) === '杭州一厂');
  pass('顶栏显示模拟环境标签与模拟时间', (await cdp.eval('document.querySelector(\'[data-testid="env-badge"]\')?.innerText.includes("模拟环境") && document.querySelector(\'[data-testid="sim-clock"]\')?.innerText.includes("08:00")')));

  // 2. 自检
  const selfCheck = await cdp.eval('window.__v4SelfCheck()');
  pass('__v4SelfCheck() 全部通过', selfCheck && selfCheck.failed === 0 && selfCheck.passed === selfCheck.total, `passed=${selfCheck?.passed}/${selfCheck?.total} failed=${selfCheck?.failed}`);
  if (selfCheck?.failed) {
    for (const r of selfCheck.results.filter((x) => !x.pass)) console.log('   FAILED CHECK:', r.name, '::', r.detail);
  }
  console.log(`SELF_CHECK ${selfCheck?.passed}/${selfCheck?.total}`);

  // 3. 31 页直达（管理员）
  await cdp.eval('window.__v4.setRole("admin"); window.__v4.switchScenario("ops")');
  await sleep(300);
  const pages = await cdp.eval('Object.values(window.__v4.selectors ? {a:1} : {}) || null');
  void pages;
  const paths = [
    '/overview',
    '/compute/centers', '/compute/pool', '/compute/clusters', '/compute/groups',
    '/models/repository', '/models/images', '/models/recipes', '/models/qa',
    '/production/products', '/production/lines', '/production/customers', '/production/demands', '/production/ledger',
    '/scheduling/gateway', '/scheduling/policies', '/scheduling/requests',
    '/monitoring/compute', '/monitoring/clusters', '/monitoring/lines', '/monitoring/products', '/monitoring/gateway', '/monitoring/alerts',
    '/analytics/production', '/analytics/efficiency', '/analytics/quality', '/analytics/cost', '/analytics/customers',
    '/system/factory', '/system/users', '/system/audit',
  ];
  let reachable = 0;
  const problems = [];
  for (const p of paths) {
    await cdp.navigate(`${BASE}${p}`);
    await sleep(280);
    const info = await cdp.eval(`(() => {
      const h1 = document.querySelector('.v4-page-title')?.innerText || '';
      const content = (document.querySelector('[data-testid="v4-content"]')?.innerText || '').trim();
      const err = !!document.querySelector('[data-testid="page-error"]');
      const nf = !!document.querySelector('[data-testid="page-not-found"]');
      const np = !!document.querySelector('[data-testid="page-no-permission"]');
      return { path: location.pathname, h1, len: content.length, err, nf, np };
    })()`);
    if (info.path === p && info.h1 && info.len > 20 && !info.err && !info.nf && !info.np) reachable += 1;
    else problems.push(`${p}: ${JSON.stringify(info)}`);
  }
  pass('31 个页面直达可达且非空', reachable === 31, `reachable=${reachable}/31 ${problems.join(' | ')}`);

  // 4. 未知路由在 V4 内可恢复
  await cdp.navigate(`${BASE}/does/not/exist`);
  await sleep(400);
  pass('未知路由显示 V4 内提示并可返回总览', (await cdp.eval('!!document.querySelector(\'[data-testid="page-not-found"]\') && !!document.querySelector(\'[data-testid="not-found-home"]\')')));
  await cdp.click('[data-testid="not-found-home"]');
  await sleep(400);
  pass('点击返回生产总览生效', (await cdp.eval('location.pathname')) === '/overview');

  // 5. 权限过滤（查看者不可见操作日志；操作员不可见用户管理）
  await cdp.eval('window.__v4.setRole("viewer")');
  await sleep(300);
  pass('查看者导航隐藏操作日志与用户管理', await cdp.eval('!document.querySelector(\'[data-testid="nav-item-system-audit"]\') && !document.querySelector(\'[data-testid="nav-item-system-users"]\')'));
  await cdp.navigate(`${BASE}/system/audit`);
  await sleep(400);
  pass('查看者直达操作日志显示无权限说明', await cdp.eval('!!document.querySelector(\'[data-testid="page-no-permission"]\')'));
  await cdp.eval('window.__v4.setRole("operator")');
  await sleep(300);
  await cdp.navigate(`${BASE}/system/audit`);
  await sleep(400);
  pass('操作员可访问操作日志页', await cdp.eval('!!document.querySelector(\'[data-testid="page-P31"]\')'));
  await cdp.navigate(`${BASE}/system/users`);
  await sleep(400);
  pass('操作员直达用户与权限显示无权限说明', await cdp.eval('!!document.querySelector(\'[data-testid="page-no-permission"]\')'));
  await cdp.eval('window.__v4.setRole("admin")');
  await sleep(250);

  // 6. 演示控制：场景切换 / 重置确认 / 推进时钟 / 故障注入与恢复 / 角色下拉 / 搜索
  await cdp.navigate(`${BASE}/overview`);
  await sleep(400);
  await cdp.click('[data-testid="scenario-fresh"]');
  await sleep(500);
  pass('切换从零建厂场景：空厂投建指引可见', (await cdp.eval('window.__v4.getScenario()')) === 'fresh' && (await cdp.eval('!!document.querySelector(\'[data-testid="overview-fresh"]\') && document.body.innerText.includes("投建指引")')));
  pass('fresh 顶栏工厂名显示占位', (await cdp.eval('document.querySelector(\'[data-testid="factory-name"]\')?.innerText')) === '尚未创建工厂');
  await cdp.click('[data-testid="scenario-ops"]');
  await sleep(500);
  await cdp.click('[data-testid="demo-reset"]');
  await sleep(250);
  pass('重置打开二次确认弹窗', await cdp.eval('!!document.querySelector(\'[data-testid="demo-reset-confirm"]\')'));
  await cdp.click('[data-testid="demo-reset-confirm"]');
  await sleep(500);
  pass('确认重置后 ops 回到 08:00 基线', (await cdp.eval('window.__v4.getState().clock')) === '2026-12-29T08:00:00+08:00' && (await cdp.eval('window.__v4.getState().seq')) === 0);

  await cdp.click('[data-testid="advance-clock"]');
  await sleep(450);
  pass('advance-clock 推进 1 小时到 09:00', (await cdp.eval('window.__v4.getState().clock')) === '2026-12-29T09:00:00+08:00');

  await cdp.click('[data-testid="inject-fault"]');
  await sleep(500);
  pass('inject-fault 注入 L02 故障并产生告警', (await cdp.eval('window.__v4.getState().faults.filter(f=>f.status==="active").length')) === 1 && (await cdp.eval('window.__v4.getState().alerts.filter(a=>a.status==="待确认").length')) === 1 && (await cdp.eval('!!document.querySelector(\'[data-testid="recover-fault"]\')')));
  pass('故障后有效产能 100k/20k、轮询仅 L01', await cdp.eval('(() => { const s = window.__v4.getState(); const sel = window.__v4.selectors; return sel.lineCapacityDetailAt(s, s.productionLines.find(l=>l.id==="L02"), s.clock).effective.in === 0 && sel.availablePolicyTargets(s, "PL01", s.clock).join(",") === "L01"; })()'));
  await cdp.click('[data-testid="recover-fault"]');
  await sleep(500);
  pass('recover-fault 恢复产能并自动恢复告警', await cdp.eval('(() => { const s = window.__v4.getState(); const sel = window.__v4.selectors; return s.faults.every(f=>f.status==="recovered") && s.alerts.filter(a=>a.status==="已恢复").length >= 1 && sel.availablePolicyTargets(s, "PL01", s.clock).length === 2; })()'));

  // 角色下拉（真实 UI 变更）
  await cdp.eval(`(() => {
    const el = document.querySelector('[data-testid="role-select"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, 'viewer');
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(400);
  pass('role-select 切换查看者生效', (await cdp.eval('window.__v4.getRole()')) === 'viewer');
  await cdp.eval('window.__v4.setRole("admin")');
  await sleep(250);

  // 搜索 ⌘K 面板
  await cdp.click('[data-testid="global-search"]');
  await sleep(300);
  pass('搜索面板打开并列出菜单', await cdp.eval('!!document.querySelector(\'[data-testid="search-input"]\') && document.querySelectorAll(\'[data-testid^="search-result-"]\').length >= 30'));
  await cdp.fill('[data-testid="search-input"]', 'L02');
  await sleep(300);
  pass('搜索对象命中 L02 相关结果', await cdp.eval('[...document.querySelectorAll(\'[data-testid^="search-result-"]\')].some(x => x.innerText.includes("L02"))'));
  await cdp.eval('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));');
  await sleep(200);

  // 6b. 刷新保留：路由、场景、时钟与故障记录不丢失
  await cdp.navigate(`${BASE}/production/ledger`);
  await sleep(350);
  await cdp.send('Page.reload', {});
  await sleep(900);
  pass('刷新后保留路由 /production/ledger 与场景进度', await cdp.eval('location.pathname === "/production/ledger" && window.__v4 && window.__v4.getScenario() === "ops" && window.__v4.getState().clock === "2026-12-29T09:00:00+08:00" && window.__v4.getState().faults.length === 1'));
  pass('刷新后页面正常渲染（非空白）', await cdp.eval('!!document.querySelector(\'[data-testid="page-P14"]\') && (document.querySelector(\'[data-testid="v4-content"]\')?.innerText || "").length > 30'));

  // 7. 控制台错误 & 网络请求检查
  const netReq = await cdp.eval(`(() => {
    const all = performance.getEntriesByType('resource').map(e => e.name);
    return all.filter(u => /(^|\\/)(api|v1|healthz)(\\/|$)/.test(new URL(u).pathname));
  })()`);
  const consoleErrors = cdp.console.filter((c) => c.type === 'error').map((c) => c.args);
  const logErrors = cdp.logs.slice();
  pass('无 /api、/v1、/healthz 请求', Array.isArray(netReq) && netReq.length === 0 && cdp.network.length === 0, JSON.stringify(netReq));
  pass('无 console/page error', consoleErrors.length === 0 && logErrors.length === 0, JSON.stringify([...consoleErrors, ...logErrors]).slice(0, 400));
} catch (e) {
  pass('smoke 脚本异常', false, e instanceof Error ? e.stack || e.message : String(e));
} finally {
  try {
    cdp?.ws?.close();
  } catch {}
  try {
    browser.proc.kill('SIGKILL');
  } catch {}
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\nSUMMARY passed=${passed} failed=${failed} total=${results.length}`);
process.exit(failed > 0 ? 1 : 0);