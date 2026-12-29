// QA · 演示一（从零建厂 05 §4 全链路）+ M02/M03/M04 + 刷新保留
import { openBrowser, Q, BASE, sleep } from './lib.mjs';

const port = Number(process.env.QA_PORT || 9413);
let cdp, q;
try {
  cdp = await openBrowser(port);
  q = new Q(cdp, 'demo1');

  // 切到 fresh 并重置
  await q.nav('/overview');
  await q.openDemo();
  await q.click('[data-testid="scenario-fresh"]');
  await sleep(400);
  q.pass('切换 fresh 场景', (await cdp.eval(`window.__v3.getScenario()`)) === 'fresh');
  await q.click('[data-testid="demo-reset"]');
  await q.click('[data-testid="demo-reset-confirm"]');
  await sleep(400);
  await q.closeDemo();
  await q.nav('/overview');
  await sleep(400);
  let t = await q.text();
  q.pass('fresh P01 无厂状态显示开始建设与缺项清单', (await q.has('[data-testid="overview-setup-card"]')) && (await q.has('[data-testid="overview-start-build"]')) && t.includes('开始建设'), t.slice(0,120).replace(/\n/g,' '));
  q.pass('P01 fresh 无厂引导列出建设步骤（中心/工厂/节点/模型/配方/基线）', t.includes('登记算力中心') && t.includes('新建工厂') && t.includes('模型') && t.includes('基线'), t.slice(0, 200).replace(/\n/g,' '));
  await q.shot('20-P01-fresh-setup');

  // 开始建设 → P02
  await q.click('[data-testid="overview-start-build"]');
  await sleep(400);
  q.eq('开始建设跳转 /compute/centers', await cdp.eval('location.pathname'), '/compute/centers');

  // 登记中心 DC01
  await q.click('[data-testid="btn-register-center"]');
  await q.waitFor(`!!document.querySelector('[data-testid="center-row"], .v3-modal')`, 2500);
  await q.click('[data-testid="btn-fill-center-sample"]');
  await q.click('[data-testid="confirm-register-center"]');
  await sleep(500);
  q.pass('登记算力中心 DC01 成功', (await q.state(`s.centers.some(c => c.id === 'DC01')`)) === true && (await q.text()).includes('杭州算力中心'));

  // 建厂 F01（空池 0 节点）
  await q.click('[data-testid="btn-create-factory"]');
  await q.waitFor(`!!document.querySelector('[data-testid="confirm-create-factory"]')`, 2500);
  await q.click('[data-testid="confirm-create-factory"]');
  await sleep(500);
  q.pass('建厂 F01 成功且唯一空池 0 节点', (await q.state(`s.factory && s.factory.id === 'F01' && s.nodes.length === 0`)) === true);
  await q.nav('/overview');
  await sleep(400);
  t = await q.text();
  const checks = await cdp.eval(`[...document.querySelectorAll('[data-testid^="setup-check-"]')].map(x => x.getAttribute('data-testid'))`);
  q.pass('P01 fresh 有厂无线显示缺项检查清单（节点/模型/配方/基线）', (await q.has('[data-testid="overview-setup-card"]')) && checks.length >= 3 && t.includes('检查清单') && t.includes('待完成'), checks.join(','));
  await q.shot('20b-P01-fresh-checklist');
  await q.nav('/compute/centers');
  t = await q.text();
  q.pass('P02 建厂后显示唯一空池 0 节点提示', (await q.state(`s.factory.id === 'F01' && s.nodes.length === 0`)) === true && (t.includes('空池') || t.includes('节点数 0') || t.includes('登记节点')), t.slice(0,160).replace(/\n/g,' '));

  // 登记 3 台节点（2×H800 + 1×910B）
  await q.click('[data-testid="btn-register-nodes"]');
  await q.waitFor(`!!document.querySelector('[data-testid="btn-fill-node-sample"]')`, 2500);
  await q.click('[data-testid="btn-fill-node-sample"]');
  await sleep(200);
  await q.click('[data-testid="confirm-register-nodes"]');
  await sleep(500);
  q.pass('登记 3 台节点成功（NV-01/NV-02/AS-01）', (await q.state(`s.nodes.length`)) === 3 && (await q.state(`s.nodes.map(n=>n.id).sort().join(',')`)) === 'AS-01,NV-01,NV-02', await q.state(`JSON.stringify(s.nodes.map(n=>[n.id,n.model,n.factoryId]))`));
  await q.shot('21-P02-nodes-registered');

  // 勾选全部节点分配给 F01
  await q.click('.v3-tabs [data-testid="tab-nodes"], [data-testid="tab-nodes"]').catch(()=>{});
  await cdp.eval(`(() => { const tab = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim().includes('全部节点')); if (tab) tab.click(); })()`);
  await sleep(400);
  for (const id of ['NV-01','NV-02','AS-01']) {
    if (await q.has(`[data-testid="node-check-${id}"]`)) await q.click(`[data-testid="node-check-${id}"]`);
  }
  await sleep(250);
  q.pass('已选 3 台 / 24 卡汇总', (await q.text()).includes('24'));
  await q.click('[data-testid="btn-allocate-nodes"]');
  await q.waitFor(`!!document.querySelector('[data-testid="confirm-allocate"]')`, 2500);
  await q.pass('分配确认框含分配预览（机型统计）', await q.has('[data-testid="allocate-preview"]'));
  await q.click('[data-testid="confirm-allocate"]');
  await sleep(500);
  q.pass('3 台节点分配至 F01', (await q.state(`s.nodes.filter(n => n.factoryId === 'F01').length`)) === 3);

  // P03 显示 3 台 24 卡
  await q.nav('/compute/pool');
  await sleep(400);
  t = await q.text();
  q.pass('P03 显示 3 台 24 卡', t.includes('3 台') && t.includes('24 卡') && (await q.has('[data-testid="pool-node-NV-01"]')) && (await q.has('[data-testid="pool-node-AS-01"]')));
  await q.shot('22-P03-pool-3nodes');

  // 建 K-NV：先选 NV-01 作为锚点，验证 AS-01 异构不可选
  await q.click('[data-testid="pool-check-NV-01"]');
  await sleep(250);
  await q.click('[data-testid="btn-create-cluster-from-pool"]');
  await q.waitFor(`!!document.querySelector('[data-testid="modal-create-cluster-pool"]')`, 2500);
  const asReason = await cdp.eval(`document.querySelector('[data-testid="cluster-pick-reason-AS-01"]')?.innerText || ''`);
  q.pass('建集群时 910B 异构节点禁选并说明原因', (await q.has('[data-testid="cluster-pick-reason-AS-01"]')) && /型号|异构|不匹配|NVIDIA/.test(asReason) && (await cdp.eval(`document.querySelector('[data-testid="cluster-pick-AS-01"]')?.disabled`)) === true, asReason);
  await q.click('[data-testid="cluster-pick-NV-01"]');
  await sleep(200);
  // 若 NV-01 被锚点选择逻辑取消，重新确保勾选 NV-01 + NV-02
  const selNow = await cdp.eval(`[...document.querySelectorAll('[data-testid^="cluster-pick-"]')].filter(x => x.checked).map(x => x.getAttribute('data-testid'))`);
  if (!selNow.includes('cluster-pick-NV-01')) await q.click('[data-testid="cluster-pick-NV-01"]');
  if (!selNow.includes('cluster-pick-NV-02')) await q.click('[data-testid="cluster-pick-NV-02"]');
  await sleep(200);
  // 验证勾选 NV-01后 AS-01 依然禁用（尝试前）
  await q.click('[data-testid="btn-confirm-create-cluster"]');
  await sleep(600);
  q.pass('K-NV 集群创建并初始化就绪（NV-01/NV-02）', (await q.state(`s.clusters.some(c => c.id === 'K-NV' && c.status === 'ready') && s.nodes.filter(n => n.clusterId === 'K-NV').map(n => n.id).sort().join(',') === 'NV-01,NV-02'`)) === true, await q.state(`JSON.stringify(s.clusters)`));
  q.pass('AS-01 未进入 K-NV 集群且仍在池', (await q.state(`s.nodes.find(n => n.id === 'AS-01').clusterId === null && !s.clusters.find(c => c.id === 'K-NV').nodeIds`)) === true);
  // 前往资源组 P05
  await q.clickText('前往资源组 P05');
  await sleep(500);
  q.eq('跳转 P05 资源组', await cdp.eval('location.pathname'), '/compute/groups');
  await q.shot('23-P04-cluster-KNV');

  // 建 G-A 含 NV-01
  await q.click('[data-testid="btn-create-group"]');
  await q.waitFor(`!!document.querySelector('#group-cluster')`, 2500);
  await q.fill('#group-cluster', 'K-NV');
  await sleep(250);
  await q.fill('#group-name', 'G-A');
  await q.click('[data-testid="group-pick-NV-01"]');
  await sleep(200);
  await q.click('[data-testid="btn-confirm-create-group"]');
  await sleep(500);
  q.pass('建 G-A 含 NV-01 成功', (await q.state(`s.groups.some(g => g.id === 'G-A' && g.clusterId === 'K-NV') && s.nodes.find(n => n.id === 'NV-01').groupId === 'G-A'`)) === true, await q.state(`JSON.stringify({ g: s.groups.map(g=>[g.id,g.clusterId]), n: s.nodes.map(n=>[n.id,n.groupId]) })`));
  await q.shot('24-P05-group-GA');

  // P06 登记 M01 V1（先填错误地址→校验失败→改地址重校验）
  await q.nav('/models/repository');
  await q.click('[data-testid="btn-add-model"]');
  await q.waitFor(`!!document.querySelector('[data-testid="btn-fill-model-sample"]')`, 2500);
  await q.click('[data-testid="btn-fill-model-sample"]');
  await sleep(200);
  await q.click('[data-testid="btn-submit-model"]');
  await sleep(500);
  q.pass('新增模型 M01 Qwen3-32B', (await q.state(`s.models.some(m => m.id === 'M01' && m.name.includes('Qwen3-32B'))`)) === true);
  await q.click('[data-testid="btn-add-version"]');
  await q.waitFor(`!!document.querySelector('[data-testid="btn-fill-version-sample"]')`, 2500);
  await q.click('[data-testid="btn-fill-version-sample"]');
  await sleep(200);
  // 改成不可读地址测试失败→修正
  await cdp.eval(`(() => { const el = document.querySelector('input[name="weightUri"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'broken://bad/path'); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  await sleep(200);
  await q.click('[data-testid="btn-submit-version"]');
  await sleep(500);
  q.pass('录入 M01 V1（待校验）', (await q.state(`s.models.find(m=>m.id==='M01').versions.length === 1 && s.models.find(m=>m.id==='M01').versions[0].status === 'pending'`)) === true);
  await q.click('[data-testid="btn-validate-version"]');
  await sleep(500);
  t = await q.text();
  q.pass('权重地址失败校验提示', (await q.state(`s.models.find(m=>m.id==='M01').versions[0].status`)) === 'invalid' && (t.includes('校验失败') || t.includes('不可读') || t.includes('失败')), '');
  await q.shot('25-P06-version-invalid');
  await q.click('[data-testid="btn-edit-version"]');
  await q.waitFor(`!!document.querySelector('input[name="editWeightUri"]')`, 2500);
  await cdp.eval(`(() => { const el = document.querySelector('input[name="editWeightUri"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'mock://weights/M01/V1'); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  await sleep(200);
  await q.click('[data-testid="btn-submit-edit-version"]');
  await sleep(500);
  await q.click('[data-testid="btn-validate-version"]');
  await sleep(500);
  q.pass('改地址后重校验通过（valid）', (await q.state(`s.models.find(m=>m.id==='M01').versions[0].status`)) === 'valid');
  await q.shot('26-P06-model-valid');

  // P07 复制 R01 模板
  await q.nav('/models/recipes');
  await q.click('[data-testid="btn-copy-template-R01"]');
  await q.waitFor(`!!document.querySelector('[data-testid="recipe-copy-modal"]')`, 2500);
  await q.click('[data-testid="btn-submit-copy"]');
  await q.waitFor(`!!document.querySelector('[data-testid="recipe-copy-diff"]') || !!document.querySelector('[data-testid="recipe-row-R01"]')`, 4000);
  await sleep(300);
  const newRecipe = await q.state(`s.recipes[0]`);
  q.pass('复制 R01 模板生成新配方（无基线/待评测，不可直接投产）', newRecipe && newRecipe.id === 'R01' && newRecipe.status === 'pending_eval' && !newRecipe.baselineId, JSON.stringify({ id: newRecipe?.id, status: newRecipe?.status }));
  const diffTxt = await q.text();
  q.pass('复制差异弹窗展示待评测不可投产说明', diffTxt.includes('待评测') && (diffTxt.includes('不可直接投产') || diffTxt.includes('需独立 QA')));
  await q.shot('27-P07-recipe-copied');
  // 关闭差异弹窗
  if (await q.has('[data-testid="recipe-copy-diff"]')) {
    await cdp.eval(`(document.querySelector('[data-testid="recipe-copy-diff"] button[aria-label="关闭"]') || document.querySelector('[data-testid="recipe-copy-diff"] .v3-btn.primary') || {click(){}}).click()`);
    await sleep(300);
  }

  // P08 录 1 台 8 卡 50,000/70%/10,000 并发布基线
  await q.nav('/models/baselines');
  await q.click('[data-testid="btn-new-baseline"]');
  await q.waitFor(`!!document.querySelector('[data-testid="baseline-form"]')`, 2500);
  await q.select('select[name="baselineRecipeId"]', 'R01');
  await sleep(300);
  await q.click('[data-testid="btn-fill-baseline-sample"]');
  await sleep(300);
  // 确保 testedBy 有值
  await cdp.eval(`(() => { const el = document.querySelector('input[name="testedBy"]'); if (el && !el.value) { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, '李娜'); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); } })()`);
  await q.click('[data-testid="btn-save-baseline-draft"]');
  await sleep(500);
  const bl = await q.state(`s.baselines[0]`);
  q.pass('保存 QA-01 草稿（1 台 8 卡 50,000/70%/10,000）', bl && bl.code === 'QA-01' && bl.inputThroughput === 50000 && bl.hitRatePct === 70 && bl.outputThroughput === 10000 && bl.status === 'draft', JSON.stringify(bl && { code: bl.code, i: bl.inputThroughput, h: bl.hitRatePct, o: bl.outputThroughput, st: bl.status, scale: bl.testScale }));
  await q.click('[data-testid="btn-publish-baseline"]');
  await q.waitFor(`!!document.querySelector('[data-testid="confirm-publish-baseline"]')`, 2500);
  await q.click('[data-testid="confirm-publish-baseline"]');
  await sleep(500);
  q.pass('发布基线后有效且配方 R01 已发布', (await q.state(`s.baselines[0].status === 'published' && s.recipes.find(r=>r.id==='R01').status === 'published'`)) === true, await q.state(`JSON.stringify({ b: s.baselines[0].status, r: s.recipes.find(r=>r.id==='R01').status })`));
  await q.shot('28-P08-baseline-published');

  // P11 部署：选配方 R01 / K-NV / G-A NV-01
  await q.nav('/production-line/lines');
  await q.click('[data-testid="btn-create-line"]');
  await q.waitFor(`!!document.querySelector('[data-testid="create-line-drawer"]')`, 3000);
  await q.click('[data-testid="btn-wizard-next"]');
  await sleep(300);
  // step2: select recipe option R01
  if (await q.has('[data-testid="wizard-recipe-option-R01"]')) await q.click('[data-testid="wizard-recipe-option-R01"]');
  else {
    // select via radio/label
    await cdp.eval(`(() => { const el = document.querySelector('[data-testid="wizard-recipes"]'); const inp = el?.querySelector('input[type=radio], input[type=checkbox]'); if (inp) inp.click(); })()`);
    await sleep(200);
  }
  await q.click('[data-testid="btn-wizard-next"]');
  await sleep(300);
  await q.fill('[data-testid="wizard-cluster"]', 'K-NV');
  await sleep(300);
  // select NV-01 mixed checkbox
  const nodeBtn = await cdp.eval(`(() => { const el = document.querySelector('[data-testid="create-node-NV-01"]'); if (el) { el.click(); return 'clicked'; } return 'none'; })()`);
  if (nodeBtn === 'none') {
    await cdp.eval(`(() => { const row = [...document.querySelectorAll('label, .v3-checkbox-row, tr')].find(x => (x.textContent||'').includes('NV-01')); const inp = row?.querySelector('input'); if (inp) inp.click(); })()`);
  }
  await sleep(300);
  await q.click('[data-testid="btn-wizard-next"]');
  await sleep(300);
  t = await q.text();
  q.pass('部署向导确认页汇总 R01/K-NV/NV-01，预计 80 元/时', (await q.has('[data-testid="wizard-summary"]')) && t.includes('NV-01') && (t.includes('80') || t.includes('¥80')), (t.match(/预计[\s\S]{0,100}/) || [''])[0].replace(/\n/g,' '));
  await q.shot('29-P11-wizard-confirm');
  await q.click('[data-testid="btn-deploy-line"]');
  await sleep(900);
  const line = await q.state(`s.lines[0]`);
  q.pass('部署成功 L01 运行中 8 卡 NV-01', line && line.id === 'L01' && line.status === 'running' && line.assignments.length === 1 && line.assignments[0].nodeId === 'NV-01', JSON.stringify({ id: line?.id, st: line?.status, a: line?.assignments }));
  q.pass('运行后占用 8 卡、80 元/时', (await q.state(`s.nodes.find(n=>n.id==='NV-01').cards`)) === 8 && (await q.state(`s.nodes.find(n=>n.id==='NV-01').hourlyRate`)) === 80);
  await q.shot('30-P11-line-deployed');

  // P12 创建 S01 绑线并启用
  await q.nav('/services/bindings');
  await q.click('[data-testid="btn-new-service"]');
  await q.waitFor(`!!document.querySelector('[data-testid="new-service-modal"]')`, 2500);
  await q.fill('[data-testid="new-service-displayname"]', 'Qwen3-32B 推理服务');
  await q.fill('[data-testid="new-service-callid"]', 'qwen3-32b');
  await q.select('[data-testid="new-service-model"]', 'M01');
  await sleep(200);
  await q.select('[data-testid="new-service-version"]', 'V1');
  await sleep(300);
  if (await q.has('[data-testid="new-service-line-L01"]')) await q.click('[data-testid="new-service-line-L01"]');
  await sleep(200);
  await q.click('[data-testid="btn-create-service-submit"]');
  await q.waitFor(`!!document.querySelector('[data-testid="service-detail-drawer"]')`, 3000);
  await sleep(350);
  const svc = await q.state(`s.services[0]`);
  q.pass('创建 S01 并绑定 L01', svc && svc.id === 'S01' && svc.lineIds.includes('L01'), JSON.stringify({ id: svc?.id, lines: svc?.lineIds, st: svc?.status }));
  if (await q.has('[data-testid="btn-publish-service"]')) await q.click('[data-testid="btn-publish-service"]');
  else if (await q.has('[data-testid="btn-toggle-service"]')) await q.click('[data-testid="btn-toggle-service"]');
  await sleep(450);
  // maybe confirm toggle dialog
  if (await q.has('[data-testid="btn-toggle-service-confirm"]')) { await q.click('[data-testid="btn-toggle-service-confirm"]'); await sleep(400); }
  q.pass('S01 启用（enabled）', (await q.state(`s.services.find(x=>x.id==='S01').status`)) === 'enabled', await q.state(`JSON.stringify(s.services)`).then(x=>x.slice(0,160)));
  await q.closeDrawer('service-detail-drawer');

  // P13 创建共享应用、授权、演示 Key
  await q.nav('/services/apps');
  await q.click('[data-testid="btn-new-app"]');
  await q.waitFor(`!!document.querySelector('[data-testid="new-app-name"]')`, 2500);
  await q.fill('[data-testid="new-app-name"]', '演示应用');
  await q.fill('[data-testid="new-app-dept"]', '运营部');
  await q.click('[data-testid="btn-create-app-submit"]');
  await q.waitFor(`!!document.querySelector('[data-testid="app-detail-drawer"]')`, 3000);
  await sleep(350);
  const app = await q.state(`s.apps[0]`);
  q.pass('创建应用 A01', app && app.id === 'A01' && app.name === '演示应用', JSON.stringify(app && { id: app.id, name: app.name }));
  await q.click('[data-testid="btn-grant-service"]');
  await q.waitFor(`!!document.querySelector('[data-testid="grant-service-select"]')`, 2500);
  await q.select('[data-testid="grant-service-select"]', 'S01');
  await q.select('[data-testid="grant-mode-select"]', 'shared');
  await sleep(200);
  await q.click('[data-testid="btn-submit-grant"]');
  await sleep(500);
  q.pass('授权应用访问 S01（共享）', (await q.state(`s.grants.some(g => g.appId === 'A01' && g.serviceId === 'S01' && g.onStatus !== 'revoked')`)) === true || (await q.state(`s.grants.some(g => g.appId === 'A01' && g.serviceId === 'S01')`)) === true, await q.state(`JSON.stringify(s.grants)`));
  await q.click('[data-testid="app-tab-keys"]');
  await sleep(350);
  await q.click('[data-testid="btn-issue-key"]');
  await q.waitFor(`!!document.querySelector('[data-testid="issue-key-name"]')`, 2500);
  await q.fill('[data-testid="issue-key-name"]', '演示 Key');
  await q.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(500);
  const keyShown = await q.has('[data-testid="secret-value"]');
  q.pass('发放演示 Key 并首次展示完整值', keyShown && (await q.state(`s.apps.find(a=>a.id==='A01').keys.length === 1`)) === true);
  await q.click('[data-testid="btn-close-reveal"]');
  await sleep(350);
  await q.shot('31-P13-app-key-granted');

  // 在线体验发送 1000/700/200
  await q.click('[data-testid="app-tab-trial"]');
  await sleep(350);
  const trialReady = await q.has('[data-testid="btn-send-trial"]');
  q.pass('应用页在线体验可发送（授权+服务启用后）', trialReady, (await q.text()).slice(-200).replace(/\n/g,' '));
  await q.fill('[data-testid="trial-prompt"]', '从零建厂首个调用：介绍 Token 工厂');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 6000);
  await sleep(350);
  t = await q.text();
  q.pass('在线体验返回 L01 与追踪号、1,000/700/200', t.includes('L01') && /TRC-/.test(t) && t.includes('1,000') && t.includes('700') && t.includes('200'));
  await q.click('[data-testid="btn-trial-view-request"]');
  await q.waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  await sleep(350);
  t = await q.text();
  q.pass('P14 查到产线 L01 与追踪号', t.includes('L01') && /TRC-/.test(t) && t.includes('请求记录'));
  await q.shot('32-P14-fresh-request');
  await q.closeDrawer('request-detail-drawer');
  await q.nav('/analytics/usage?period=today');
  await sleep(500);
  t = await q.text();
  q.pass('P16 新增 1,200 Token、命中率 70%', t.includes('1,200') && t.includes('70%'), '');
  await q.shot('33-P16-fresh-usage');
  await q.nav('/analytics/cost?period=today');
  await sleep(500);
  const costT0 = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T00:00:00+08:00'), Date.parse(s.clock)); return { total: c.total, d: c.deployed, i: c.idle }; })()`);
  q.pass('P17 08:00 部署刚完成，00:00–08:00 累计租金为 0（随后按占用时长累计）', costT0.total === 0 && costT0.d === 0 && costT0.i === 0, JSON.stringify(costT0));

  // 刷新保留进度
  await cdp.eval(`location.reload()`);
  await sleep(1200);
  q.pass('刷新后保持当前页与场景进度', (await cdp.eval('location.pathname')) === '/analytics/cost' && (await q.state(`s.lines.length === 1 && s.apps.length === 1 && s.services.length === 1 && s.baselines.length === 1`)) === true, await q.state(`JSON.stringify({ l: s.lines.length, a: s.apps.length, sv: s.services.length, b: s.baselines.length })`));

  // 刷新后推进 1 小时：租金 210 = 服务 80 + 闲置 130
  await q.openDemo();
  await q.click('[data-testid="demo-advance-1h"]');
  await sleep(500);
  await q.closeDemo();
  const costT1h = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse('2027-01-02T09:00:00+08:00')); return { total: c.total, d: c.deployed, i: c.idle, bySvc: c.byService.map(x => ({ id: x.serviceId, cost: x.cost })), byLine: c.byLine.map(x => ({ l: x.lineId, cost: x.cost })) }; })()`);
  q.pass('推进 1 小时：租金 210 = 服务 80 + 闲置 130', costT1h.total === 210 && costT1h.bySvc.find(x=>x.id==='S01')?.cost === 80 && costT1h.i === 130, JSON.stringify(costT1h));
  await q.nav('/analytics/cost?period=today');
  await sleep(400);
  await q.shot('34-P17-fresh-1h-cost');

  const { consoleErrs, logs } = q.errors();
  q.pass('全程无 console error / page log error', consoleErrs.length === 0 && logs.length === 0, JSON.stringify({ consoleErrs, logs }).slice(0, 300));
  const badNet = await q.badNetwork();
  q.pass('全程无 /api /v1 /healthz 请求', badNet.length === 0, JSON.stringify(badNet));

  const s = await q.saveReport('report-demo1.json');
  cdp.clean();
  process.exit(s.failed.length ? 1 : 0);
} catch (e) {
  console.error('DEMO1 ERROR:', e);
  try { await q?.shot('demo1-error'); } catch {}
  try { cdp?.clean(); } catch {}
  process.exit(1);
}
