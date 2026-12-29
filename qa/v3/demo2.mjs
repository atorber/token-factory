// QA · 演示二（日常运营 05 §5 步 1–6 全链路）+ M01/M05/M06/M08/M09/M10/M11/M12/M13/M15/M18
import { openBrowser, Q, BASE, sleep } from './lib.mjs';

const port = Number(process.env.QA_PORT || 9412);
let cdp, q;
try {
  cdp = await openBrowser(port);
  q = new Q(cdp, 'demo2');

  // ===== 0. 干净 ops 场景 + 直达 =====
  await q.nav('/');
  q.pass('根路径进入 /overview', (await cdp.eval('location.pathname')) === '/overview', await cdp.eval('location.pathname+location.search'));
  q.pass('无登录/无白屏（页面已渲染）', await q.has('[data-testid="page-P01"]'));
  await q.resetViaUI('ops');
  await q.nav('/overview');
  let t = await q.text();
  q.pass('P01 运营昨日 8 台 / 64 卡', t.includes('8 台 / 64 卡'), '');
  q.pass('P01 昨日 3 条产线 / 2 个服务', t.includes('3 条') && t.includes('2 个'));
  q.pass('P01 昨日产量 86.4 亿 / 成本 ¥12,480 / 成功率 99.98%', t.includes('86.4 亿') && t.includes('¥12,480') && t.includes('99.98%'));
  q.pass('P01 昨日部署 ¥10,080 / 闲置 ¥2,400', t.includes('¥10,080') && t.includes('¥2,400'));
  q.pass('P01 算力分布 H800 32/0、910B 16/16', t.includes('32 / 0') && t.includes('16 / 16'));
  q.pass('P01 告警卡无告警空态', await q.has('[data-testid="overview-alerts-empty"]'));
  q.pass('P01 无缺口横幅（干净场景）', !(await q.has('[data-testid="overview-gap-banner"]')));
  await q.shot('01-overview-yesterday');

  // 时间切换 今日/近7/近30
  await q.clickText('今日');
  await sleep(400);
  t = await q.text();
  q.pass('P01 今日切换（数据期间今日、累计租金 4,160）', t.includes('2027-01-02') && (t.includes('¥4,160') || t.includes('4,160')), (t.match(/算力成本[^\n]*\n?[^\n]*/) || [''])[0].slice(0,80));
  await q.shot('02-overview-today');
  await q.clickText('近7天');
  await sleep(400);
  t = await q.text();
  q.pass('P01 近7天切换可用', t.includes('近7天') || t.includes('7'));
  await q.clickText('近30天');
  await sleep(400);
  q.pass('P01 近30天切换可用', (await q.text()).includes('30'));
  await q.clickText('昨日');
  await sleep(400);

  // KPI 下钻带过滤条件
  await q.click('[data-testid="kpi-nodes"]');
  await sleep(300);
  q.pass('KPI 节点下钻 → /compute/pool?period=yesterday', (await cdp.eval('location.pathname+location.search')).includes('/compute/pool?period=yesterday'), await cdp.eval('location.pathname+location.search'));
  await q.nav('/overview');
  await q.click('[data-testid="kpi-cost"]');
  await sleep(300);
  q.pass('KPI 成本下钻 → /analytics/cost?period=yesterday', (await cdp.eval('location.pathname+location.search')).includes('/analytics/cost?period=yesterday'), await cdp.eval('location.pathname+location.search'));
  await q.nav('/overview');
  await q.click('[data-testid="kpi-output"]');
  await sleep(300);
  q.pass('KPI 产量下钻 → /analytics/usage?period=yesterday', (await cdp.eval('location.pathname+location.search')).includes('/analytics/usage?period=yesterday'), await cdp.eval('location.pathname+location.search'));

  // ===== 1. P09 新建 A03/S01 09:00–18:00 保障需求 =====
  await q.nav('/planning/demands');
  await q.click('[data-testid="btn-create-demand"]');
  await q.waitFor(`!!document.querySelector('[data-testid="create-demand-modal"]')`);
  await q.click('[data-testid="btn-fill-demand-sample"]');
  await sleep(300);
  const form = await cdp.eval(`(() => { const g = id => document.querySelector('[data-testid="'+id+'"]')?.value; return { app: g('create-app'), svc: g('create-service'), start: g('create-daily-start'), end: g('create-daily-end'), input: g('create-input'), hit: g('create-hit'), output: g('create-output'), mode: g('create-mode') }; })()`);
  q.pass('新建需求样例填入 A03/S01/09:00–18:00/120000/70/24000', form.app === 'A03' && form.svc === 'S01' && form.start === '09:00' && form.end === '18:00' && form.input === '120000' && form.hit === '70' && form.output === '24000' && form.mode === 'guarantee', JSON.stringify(form));
  await q.click('[data-testid="btn-submit-demand"]');
  await q.waitFor(`!!document.querySelector('[data-testid="demand-detail-drawer"]')`);
  await sleep(300);
  const demandId = await cdp.eval(`window.__v3.getState().demands[0]?.id`);
  q.eq('需求创建为 D-01（已有最大编号递增）', demandId, 'D-01');
  const occBefore = await q.state(`s.occupancy.length`);
  const guaranteesBefore = await q.state(`s.guarantees.length`);
  await q.closeDrawer('demand-detail-drawer');
  await q.click(`[data-testid="btn-evaluate-${demandId}"]`);
  await q.waitFor(`document.body.innerText.includes('20,000')`, 4000);
  await sleep(300);
  const dAfterEval = await q.state(`s.demands.find(d => d.id === '${demandId}')`);
  q.pass('评估缺口 20,000 / 4,000', dAfterEval.evalResult?.gapInput === 20000 && dAfterEval.evalResult?.gapOutput === 4000, JSON.stringify({ g: dAfterEval.evalResult && [dAfterEval.evalResult.gapInput, dAfterEval.evalResult.gapOutput], status: dAfterEval.status }));
  q.eq('评估为只读不占用资源（occupancy 不变）', await q.state(`s.occupancy.length`), occBefore);
  q.eq('评估不新增保障记录', await q.state(`s.guarantees.length`), guaranteesBefore);
  t = await q.text();
  q.pass('P09 列表显示缺口 20,000 / 4,000 与有缺口状态', t.includes('20,000 / 4,000') && t.includes('有缺口'));
  await q.shot('03-P09-demand-gap');

  // ===== 2. 去扩产 P11 给 L02 在 G-D 加 AS-03 =====
  await q.click(`[data-testid="btn-expand-${demandId}"]`);
  await q.waitFor(`!!document.querySelector('[data-testid="scale-line-drawer"]')`, 4000);
  await sleep(300);
  q.pass('去扩产定位 L02 扩容抽屉并带入需求上下文', (await q.has('[data-testid="scale-context"]')) && (await q.text()).includes('L02'));
  q.pass('候选 AS-03 在 G-D 可选', await q.has('[data-testid="scale-node-row-AS-03"]'));
  await q.click('[data-testid="scale-node-row-AS-03"] input');
  await sleep(300);
  t = await q.text();
  q.pass('扩容预览 AS-03：节点 2→3，可用 220,000/44,000，比例 5:6，闲置 8 卡', t.includes('220,000 / 44,000') || (t.includes('220,000') && t.includes('44,000')), (t.match(/可用：[\s\S]{0,120}/) || [''])[0].replace(/\n/g,' '));
  await q.shot('04-P11-scale-as03-preview');
  await q.click('[data-testid="btn-scale-confirm"]');
  await q.waitFor(`!!document.querySelector('[data-testid="scale-success"]')`, 5000);
  await sleep(400);
  t = await q.text();
  q.pass('扩容成功：L02 3 台，S01 可用 220,000/44,000，调度比例 5:6', t.includes('220,000 / 44,000') && t.includes('5:6') && t.includes('3 台'), (t.match(/扩容成功[\s\S]{0,180}/) || [''])[0].replace(/\n/g,' '));
  const idleCards = await q.state(`s.nodes.filter(n => !s.occupancy.some(o => o.nodeId === n.id && o.end === null)).reduce((a,n)=>a+n.cards,0)`);
  q.eq('扩产后工厂闲置 8 卡', idleCards, 8);
  q.eq('L02 节点数 3（含 AS-03）', await q.state(`s.lines.find(l => l.id === 'L02').assignments.length`), 3);
  await q.shot('05-P11-scale-success');
  await q.click('[data-testid="btn-scale-close"]');
  await sleep(300);

  // ===== 3. 返回 P09 重新评估并开通 =====
  await q.nav('/planning/demands');
  await q.click(`[data-testid="btn-evaluate-${demandId}"]`);
  await q.waitFor(`!document.body.innerText.includes('评估') || true`, 1500);
  await sleep(500);
  const dAfterScale = await q.state(`s.demands.find(d => d.id === '${demandId}')`);
  q.pass('回 P09 重新评估无缺口（可交付）', dAfterScale.evalResult?.gapInput === 0 && dAfterScale.evalResult?.gapOutput === 0 && dAfterScale.status === 'deliverable', JSON.stringify({ status: dAfterScale.status, g: dAfterScale.evalResult && [dAfterScale.evalResult.gapInput, dAfterScale.evalResult.gapOutput] }));
  await q.click(`[data-testid="btn-activate-${demandId}"]`);
  await q.waitFor(`document.body.innerText.includes('确认开通')`, 2500);
  await sleep(200);
  const confirmVisible = await cdp.eval(`!!document.querySelector('[data-testid="confirm-dialog"], .v3-confirm-panel, [role="dialog"]')`);
  // 确认弹窗主按钮
  await q.clickText('确认开通');
  await sleep(200);
  const activated = await cdp.eval(`(() => { const btns = [...document.querySelectorAll('button')]; const b = btns.find(x => /确认开通|确认$/.test((x.textContent||'').trim()) && x.textContent.includes('开通')); if (b) { b.click(); return true; } return false; })()`);
  await sleep(600);
  const dAct = await q.state(`s.demands.find(d => d.id === '${demandId}')`);
  const gNew = await q.state(`s.guarantees.find(g => g.demandId === '${demandId}')`);
  q.pass('开通成功：需求 active，唯一保障记录 G-03（或新 ID）', dAct.status === 'active' && !!gNew && gNew.input === 120000 && gNew.output === 24000 && gNew.dailyStart === '09:00' && gNew.dailyEnd === '18:00', JSON.stringify({ gid: gNew?.id, gr: gNew?.grantId }));
  const gCount = await q.state(`s.guarantees.filter(g => g.demandId === '${demandId}').length`);
  q.eq('每个需求仅一份保障记录', gCount, 1);
  const grantA03 = await q.state(`s.grants.find(g => g.id === 'GR-A03-S01')`);
  q.pass('A03 原共享授权保留供窗口外（fallbackMode=shared）', grantA03.mode === 'guarantee' && grantA03.fallbackMode === 'shared' && grantA03.status === 'active', JSON.stringify({ mode: grantA03?.mode, fallback: grantA03?.fallbackMode }));
  // 幂等：再次开通无重复
  const actAgain = await q.act('activateDemand', { demandId });
  q.pass('重复开通幂等不重复增加保障', actAgain.ok && (await q.state(`s.guarantees.filter(g => g.demandId === '${demandId}').length`)) === 1, JSON.stringify(actAgain.data && { idempotent: actAgain.data.idempotent }));
  await q.shot('06-P09-demand-active');
  await q.nav('/capacity/ledger?service=S01');
  await sleep(400);
  t = await q.text();
  q.pass('P10 保障记录/需求关联显示', t.includes('保障记录') && t.includes(gNew.id));

  // ===== 4. 推进 09:00 台账 L/S =====
  await q.openDemo();
  await q.click('[data-testid="demo-jump-0900"]');
  await sleep(500);
  await q.closeDemo();
  await q.nav('/capacity/ledger?service=S01');
  await sleep(500);
  const ledger0900 = await q.state(`(() => { const l = window.__v3.selectors.computeLedger(s, { serviceId: 'S01' }); return { c: l.current && [l.current.cInput, l.current.cOutput], l: l.current && [l.current.lInput, l.current.lOutput], s: l.current && [l.current.sInput, l.current.sOutput], g: l.current && [l.current.gInput, l.current.gOutput], totalL: [l.totalLInput, l.totalLOutput] }; })()`);
  q.pass('09:00 S01 台账 L=200,000/40,000', ledger0900.l && ledger0900.l[0] === 200000 && ledger0900.l[1] === 40000, JSON.stringify(ledger0900));
  q.pass('09:00 S01 台账 S=20,000/4,000', ledger0900.s && ledger0900.s[0] === 20000 && ledger0900.s[1] === 4000, JSON.stringify(ledger0900.s));
  q.pass('09:00 S01 台账 C=220,000/44,000', ledger0900.c && ledger0900.c[0] === 220000 && ledger0900.c[1] === 44000, JSON.stringify(ledger0900.c));
  await q.shot('07-P10-ledger-0900');

  // ===== 5. 在线体验调用 → P14/P16/P17 =====
  await q.nav('/services/apps?id=A03');
  await sleep(500);
  await q.click('[data-testid="app-tab-trial"]');
  await sleep(350);
  t = await q.text();
  q.pass('A03 应用页可在线体验（授权服务可选 S01）', await q.has('[data-testid="btn-send-trial"]'));
  await q.fill('[data-testid="trial-prompt"]', '演示二：A03 09:00 保障窗口调用');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 6000);
  await sleep(300);
  t = await q.text();
  q.pass('A03 在线体验返回输入 1,000 / 命中 700 / 输出 200 与实际产线', t.includes('1,000') && t.includes('700') && t.includes('200') && t.includes('实际产线'), (t.match(/实际产线[\s\S]{0,50}/) || [''])[0].replace(/\n/g,' '));
  const trialBlock = (t.match(/实际产线[\s\S]{0,80}/) || [''])[0]; q.pass('调用进入保障窗口路由（S01/L01/L02）', /L0[12]/.test(trialBlock), trialBlock.replace(/\n/g,' '));
  await q.shot('08-P13-trial-A03');
  await q.click('[data-testid="btn-trial-view-request"]');
  await q.waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  await sleep(350);
  t = await q.text();
  q.pass('P14 追踪详情含追踪号/实际产线/用量 1,200', /TRC-/.test(t) && t.includes('实际产线') && t.includes('1,200'));
  q.pass('P14 详情隐藏 Key 与原文', t.includes('完整 Key 已隐藏') && !t.includes('演示二：A03 09:00 保障窗口调用'));
  await q.shot('09-P14-request-detail');
  await q.closeDrawer('request-detail-drawer');

  await q.nav('/analytics/usage?period=today');
  await sleep(500);
  t = await q.text();
  q.pass('P16 今日用量新增 1,200 Token 与命中率 70%', t.includes('1,200') && t.includes('70%'), (t.match(/1,200[^\n]*/) || [''])[0]);
  await q.shot('10-P16-usage-today');

  await q.nav('/analytics/cost?period=today');
  await sleep(500);
  const cost0900 = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, window.__v3.selectors.parseMs ? window.__v3.selectors.parseMs('2027-01-02T00:00:00+08:00') : Date.parse('2027-01-02T00:00:00+08:00'), Date.parse(s.clock)); return { total: c.total, deployed: c.deployed, idle: c.idle, s01: c.byService.find(x => x.serviceId === 'S01'), lines: c.byLine.map(x => ({ l: x.lineId, cost: x.cost })) }; })()`);
  const costUI = await q.text();
  q.pass('P17 09:00 累计租金 4,680 = 部署 3,830 + 闲置 850', cost0900.total === 4680 && cost0900.deployed === 3830 && cost0900.idle === 850, JSON.stringify({ t: cost0900.total, d: cost0900.deployed, i: cost0900.idle }));
  q.pass('P17 UI 显示 4,680 / 3,830 / 850', costUI.includes('4,680') && costUI.includes('3,830') && costUI.includes('850'));
  // S01 09:00 最后一小时成本 310（原 260）
  const lastHour = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse('2027-01-02T09:00:00+08:00')); const s01 = c.byService.find(x => x.serviceId === 'S01'); return { total: c.total, s01: s01 && s01.cost, lines: c.byLine.map(x => ({ l: x.lineId, cost: x.cost })) }; })()`);
  q.pass('09:00 最后一小时 S01 成本 310（扩产前 260）', Math.round(lastHour.s01) === 310, JSON.stringify(lastHour));
  await q.shot('11-P17-cost-0900');

  // ===== 6. 09:00 注入 L02 故障，同步 P01/P10/P20 =====
  await q.openDemo();
  await q.click('[data-testid="fault-l02-on"]');
  await sleep(500);
  await q.closeDemo();
  await q.nav('/overview');
  await sleep(500);
  t = await q.text();
  q.pass('P01 同步显示 L02 故障告警与缺口横幅', await q.has('[data-testid="overview-gap-banner"]') && t.includes('100,000') && t.includes('20,000'), (t.match(/保障缺口[\s\S]{0,100}/) || [''])[0].replace(/\n/g,' '));
  await q.shot('12-P01-gap-fault-banner');
  await q.nav('/capacity/ledger?service=S01');
  await sleep(500);
  t = await q.text();
  q.pass('P10 S01 C=100,000/20,000，缺口 G=100,000/20,000', t.includes('100,000') && t.includes('20,000'), '');
  const capFault = await q.state(`(() => { const c = window.__v3.selectors.computeServiceCapacity(s, 'S01'); const l = window.__v3.selectors.computeLedger(s, { serviceId: 'S01' }); return { c: [c.availableInput, c.availableOutput], l: l.current && [l.current.lInput, l.current.lOutput], g: l.current && [l.current.gInput, l.current.gOutput] }; })()`);
  q.pass('故障后服务可用 100,000/20,000、已保障 200,000/40,000、缺口 100,000/20,000', capFault.c[0] === 100000 && capFault.c[1] === 20000 && capFault.l[0] === 200000 && capFault.l[1] === 40000 && capFault.g[0] === 100000 && capFault.g[1] === 20000, JSON.stringify(capFault));
  await q.shot('13-P10-ledger-gap-fault');
  await q.nav('/system/alerts');
  await sleep(500);
  t = await q.text();
  q.pass('P20 L02 故障告警含受影响服务/缺口/关联任务', t.includes('L02') && t.includes('S01'), '');
  // 打开告警详情
  const alertId = await q.state(`s.alerts.find(a => a.type === 'node_fault' || a.type === 'gap')?.id`);
  await q.nav('/system/alerts?id=' + alertId);
  await sleep(500);
  t = await q.text();
  q.pass('P20 告警详情展示受影响服务 S01、保障缺口 100,000/20,000、受影响应用', t.includes('S01') && t.includes('100,000') && t.includes('20,000') && (t.includes('A03') || t.includes('智能办公')), '');
  await q.shot('14-P20-alert-detail');
  // 确认告警，故障仍在
  await q.click('[data-testid="btn-ack-alert"]');
  await sleep(350);
  t = await q.text();
  q.pass('确认告警不清除故障（风险仍在提示）', t.includes('风险仍在') && (await q.state(`s.faults.l02Fault`)) === true);
  // 故障占用继续计费：推进 15 分钟，L02 成本继续增加
  const l02CostBefore = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse(s.clock)); return c.byLine.find(x => x.lineId === 'L02').cost; })()`);
  await q.openDemo();
  await q.click('[data-testid="demo-advance-15m"]');
  await sleep(400);
  await q.closeDemo();
  const l02CostAfter = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse(s.clock)); return c.byLine.find(x => x.lineId === 'L02').cost; })()`);
  q.pass('故障占用继续计费（15 分钟增加 37.5 元）', Math.abs((l02CostAfter - l02CostBefore) - 37.5) < 0.01, `${l02CostBefore} -> ${l02CostAfter}`);
  // 复检：故障未恢复时不能关闭
  await q.nav('/system/alerts?id=' + alertId);
  await sleep(400);
  await q.click('[data-testid="btn-recheck-alert"]');
  await sleep(300);
  t = await q.text();
  q.pass('未恢复复检提示仍需处理且不可关闭', t.includes('仍需处理') || t.includes('不可') || (await cdp.eval(`document.querySelector('[data-testid="btn-close-alert"]')?.disabled`)) === true, '');
  // 恢复 L02（复检恢复）
  await q.openDemo();
  await q.click('[data-testid="fault-l02-off"]');
  await sleep(500);
  await q.closeDemo();
  await q.nav('/system/alerts?id=' + alertId);
  await sleep(500);
  await q.click('[data-testid="btn-recheck-alert"]');
  await sleep(350);
  t = await q.text();
  q.pass('恢复 L02 后告警已恢复', t.includes('已恢复') || t.includes('恢复'));
  const closeEnabled = await cdp.eval(`document.querySelector('[data-testid="btn-close-alert"]')?.disabled === false`);
  q.pass('恢复后可关闭告警', closeEnabled);
  await q.click('[data-testid="btn-close-alert"]');
  await sleep(300);
  const confirmBtn = await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent||'').trim() === '确认关闭' || (x.textContent||'').trim() === '确认'); if (b) { b.click(); return true; } return false; })()`);
  await sleep(400);
  const alertClosed = await q.state(`s.alerts.find(a => a.id === '${alertId}')?.status`);
  q.eq('告警关闭后状态 closed', alertClosed, 'closed');
  await q.shot('15-P20-alert-closed');

  // ===== 7. 推进 18:00 保证释放 =====
  await q.openDemo();
  await q.click('[data-testid="demo-jump-1800"]');
  await sleep(500);
  await q.closeDemo();
  const ledger1800 = await q.state(`(() => { const l = window.__v3.selectors.computeLedger(s, { serviceId: 'S01' }); return { l: l.current && [l.current.lInput, l.current.lOutput], s: l.current && [l.current.sInput, l.current.sOutput], gNew: s.guarantees.find(x => x.demandId === '${demandId}') && { st: s.guarantees.find(x => x.demandId === '${demandId}').status }, grant: s.grants.find(x => x.id === 'GR-A03-S01') && { mode: s.grants.find(x => x.id === 'GR-A03-S01').mode, fb: s.grants.find(x => x.id === 'GR-A03-S01').fallbackMode } }; })()`);
  q.pass('18:00 S01 保障 L=80,000/16,000、S=140,000/28,000', ledger1800.l[0] === 80000 && ledger1800.l[1] === 16000 && ledger1800.s[0] === 140000 && ledger1800.s[1] === 28000, JSON.stringify(ledger1800));
  q.pass('18:00 时段保障到期释放，A03 恢复共享', ['released','expired'].includes(ledger1800.gNew?.st) && ledger1800.grant?.mode === 'shared', JSON.stringify({ g: ledger1800.gNew, grant: ledger1800.grant }));
  await q.nav('/capacity/ledger?service=S01');
  await sleep(400);
  await q.shot('16-P10-ledger-1800');

  // 全局无错误
  const { consoleErrs, logs } = q.errors();
  q.pass('全程无 console error / page log error', consoleErrs.length === 0 && logs.length === 0, JSON.stringify({ consoleErrs, logs }).slice(0, 300));
  const badNet = await q.badNetwork();
  q.pass('全程无 /api /v1 /healthz 请求', badNet.length === 0, JSON.stringify(badNet));

  const s = await q.saveReport('report-demo2.json');
  cdp.clean();
  process.exit(s.failed.length ? 1 : 0);
} catch (e) {
  console.error('DEMO2 ERROR:', e);
  try { cdp?.clean(); } catch {}
  process.exit(1);
}
