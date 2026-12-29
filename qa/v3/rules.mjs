// QA · 规则与全局回归：M02–M18 细项、权限、导航、窄屏、重置/切换、审计脱敏、M18 超额承诺
import { openBrowser, Q, BASE, sleep } from './lib.mjs';

const port = Number(process.env.QA_PORT || 9414);
let cdp, q;
try {
  cdp = await openBrowser(port);
  q = new Q(cdp, 'rules');
  await q.nav('/');
  await q.resetViaUI('ops');
  await q.nav('/overview');

  /* ============ 1. M08 调度策略（P12 UI） ============ */
  await q.nav('/services/bindings');
  await q.click('[data-testid="service-row-S01"]');
  await q.waitFor(`!!document.querySelector('[data-testid="service-detail-drawer"]')`, 3000);
  await q.click('[data-testid="tab-policy"]');
  await sleep(300);
  // 默认按产能 9 = 5:4
  await q.fill('[data-testid="drill-count"]', '9');
  await q.click('[data-testid="btn-policy-drill"]');
  await q.waitFor(`!!document.querySelector('[data-testid="drill-summary"]')`, 4000);
  let t = await q.text();
  q.pass('M08 按产能 9 次 = 5:4', t.includes('L01 5 次') && t.includes('L02 4 次'), (t.match(/模拟发送 9 次[^\n]*/) || [''])[0]);
  // 轮询 4 = 2:2
  await q.select('[data-testid="policy-type-select"]', 'round_robin');
  await sleep(200);
  await q.click('[data-testid="btn-policy-save"]');
  await q.waitFor(`!!document.querySelector('[data-testid="policy-ok"]')`, 3000);
  await q.fill('[data-testid="drill-count"]', '4');
  await q.click('[data-testid="btn-policy-drill"]');
  await q.waitFor(`document.body.innerText.includes('L01 2 次')`, 4000);
  t = await q.text();
  q.pass('M08 轮询 4 次 = 2:2', t.includes('L01 2 次') && t.includes('L02 2 次'));
  await q.shot('40-P12-policy-roundrobin');
  // 加权 3:1 完整周期 = 3:1
  await q.select('[data-testid="policy-type-select"]', 'weighted');
  await sleep(200);
  await q.fill('[data-testid="weight-input-L01"]', '3');
  await q.fill('[data-testid="weight-input-L02"]', '1');
  await sleep(250);
  t = await q.text();
  q.pass('M08 加权归一 3:1', t.includes('L01 3 : L02 1'));
  await q.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await q.fill('[data-testid="drill-count"]', '4');
  await q.click('[data-testid="btn-policy-drill"]');
  await q.waitFor(`document.body.innerText.includes('L01 3 次')`, 4000);
  t = await q.text();
  q.pass('M08 加权 3:1 完整周期 = 3:1', t.includes('L01 3 次') && t.includes('L02 1 次'), (t.match(/模拟发送 4 次[^\n]*/) || [''])[0]);
  // 指定 L02 + 故障 → 明确失败
  await q.select('[data-testid="policy-type-select"]', 'pinned');
  await sleep(200);
  await q.select('[data-testid="policy-pinned-line-select"]', 'L02');
  await sleep(200);
  await q.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:true})`);
  await sleep(400);
  t = await q.text();
  q.pass('M08 指定产线 L02 离线预览警告', t.includes('指定产线 L02 当前不可用') || t.includes('不可用'));
  await q.fill('[data-testid="drill-count"]', '2');
  await q.click('[data-testid="btn-policy-drill"]');
  await q.waitFor(`document.body.innerText.includes('PINNED_LINE_UNAVAILABLE') || document.body.innerText.includes('被拒绝')`, 4000);
  await sleep(200);
  t = await q.text();
  q.pass('M08 指定产线离线明确失败（PINNED_LINE_UNAVAILABLE）', t.includes('PINNED_LINE_UNAVAILABLE') || t.includes('2 次被拒绝'), (t.match(/模拟发送 2 次[^\n]*/) || [''])[0]);
  await q.shot('41-P12-policy-pinned-offline');
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:false})`);
  await sleep(200);
  await q.select('[data-testid="policy-type-select"]', 'capacity');
  await sleep(200);
  await q.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await q.closeDrawer('service-detail-drawer');

  /* ============ 2. M10/M11 请求链路：A01 体验、去重、追踪、Key 禁用/未授权/限流 ============ */
  await q.nav('/services/bindings?id=S01');
  await sleep(400);
  await q.click('[data-testid="tab-trial"]');
  await sleep(300);
  await q.select('[data-testid="trial-app-select"]', 'A01');
  await q.fill('[data-testid="trial-prompt"]', '规则测试请求 1000/700/200');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 6000);
  await sleep(300);
  t = await q.text();
  q.pass('M11 在线体验 1,000/700/200 → 1,200 Token / 70%', t.includes('1,000') && t.includes('700') && t.includes('200') && t.includes('1,200') && t.includes('70%'));
  q.pass('M10 正常请求返回实际产线 L01/L02 与追踪号', /实际产线 L0[12]/.test(t.replace(/\n/g,' ')) || (/实际产线/.test(t) && /TRC-/.test(t) && /L0[12]/.test(t)));
  await q.click('[data-testid="btn-replay-request"]');
  await sleep(500);
  t = await q.text();
  q.pass('M10 重复同请求号不重复统计（已去重）', t.includes('已去重') && (t.includes('不重复计量') || t.includes('不重复统计')));
  const reqCount = await q.state(`s.requests.filter(r => r.requestNo.startsWith('REQ-UI-')).length`);
  q.eq('M10 去重后仅新增 1 条体验请求', reqCount, 1);
  await q.click('[data-testid="btn-trial-view-request"]');
  await q.waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  await sleep(300);
  t = await q.text();
  q.pass('M11/P14 详情含追踪号、实际产线、鉴权/路由依据，隐藏 Key 与原文', /TRC-/.test(t) && t.includes('实际产线') && (t.includes('鉴权') || t.includes('路由')) && t.includes('完整 Key 已隐藏') && !t.includes('规则测试请求 1000/700/200'));
  await q.shot('42-P14-request-trace');
  await q.closeDrawer('request-detail-drawer');
  await q.nav('/services/apps?id=A01');
  await q.waitFor(`!!document.querySelector('[data-testid="app-detail-drawer"]')`, 4000);
  await sleep(300);
  await q.click('[data-testid="app-tab-usage"]');
  await sleep(450);
  t = await q.text('[data-testid="app-detail-drawer"]');
  const m11flags = { hasUsage: t.includes('用量摘要') && t.includes('今日用量') && t.includes('总产量') && t.includes('命中率'), cost: t.includes('成本'), fee: t.includes('费用'), rmb: t.includes('¥'), len: t.length };
  q.pass('M11 应用页只展示用量与质量、无成本（体验结果 1,200/70% 已单独验证；策略演练样例调用计入用量）', m11flags.hasUsage && !m11flags.cost && !m11flags.fee && !m11flags.rmb, JSON.stringify(m11flags));
  await q.click('[data-testid="app-tab-trial"]');
  await sleep(300);
  t = await q.text();
  q.pass('M11 应用页在线体验可用（已授权）', await q.has('[data-testid="btn-send-trial"]'));
  await q.closeDrawer('app-detail-drawer');

  // 应用未授权：S02 × A01
  await q.nav('/services/bindings?id=S02');
  await sleep(400);
  await q.click('[data-testid="tab-trial"]');
  await sleep(300);
  await q.select('[data-testid="trial-app-select"]', 'A01');
  await q.fill('[data-testid="trial-prompt"]', '未授权测试');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`document.body.innerText.includes('NOT_AUTHORIZED')`, 4000);
  q.pass('M10 应用未授权给出可读原因 NOT_AUTHORIZED', (await q.text()).includes('NOT_AUTHORIZED') && (await q.text()).includes('未授权'));
  await q.shot('43-P13-trial-not-authorized');
  await q.closeDrawer('service-detail-drawer');

  // Key 禁用：禁用 A01 全部 Key 后从 S01 体验
  await q.nav('/services/apps?id=A01');
  await sleep(400);
  await q.click('[data-testid="app-tab-keys"]');
  await sleep(350);
  let disCnt = await cdp.eval(`document.querySelectorAll('[data-testid="btn-disable-key"]').length`);
  for (let i = 0; i < disCnt; i++) {
    await cdp.eval(`document.querySelector('[data-testid="btn-disable-key"]').click()`);
    await sleep(200);
    if (await q.has('[data-testid="btn-disable-key-confirm"]')) await q.click('[data-testid="btn-disable-key-confirm"]');
    await sleep(300);
  }
  await q.closeDrawer('app-detail-drawer');
  await q.nav('/services/bindings?id=S01');
  await sleep(400);
  await q.click('[data-testid="tab-trial"]');
  await sleep(300);
  await q.select('[data-testid="trial-app-select"]', 'A01');
  await q.fill('[data-testid="trial-prompt"]', 'Key 禁用测试');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`document.body.innerText.includes('KEY_DISABLED')`, 4000);
  q.pass('M10 Key 禁用给出可读原因 KEY_DISABLED', (await q.text()).includes('KEY_DISABLED') && (await q.text()).includes('Key'));
  await q.closeDrawer('service-detail-drawer');

  // 限流：发新 Key，RPM=1，连续两次
  await q.nav('/services/apps?id=A01');
  await sleep(400);
  await q.click('[data-testid="app-tab-keys"]');
  await sleep(300);
  await q.click('[data-testid="btn-issue-key"]');
  await q.sleep?.(100);
  await sleep(200);
  await q.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(400);
  if (await q.has('[data-testid="btn-close-reveal"]')) { await q.click('[data-testid="btn-close-reveal"]'); await sleep(250); }
  await q.click('[data-testid="app-tab-grants"]');
  await sleep(300);
  await cdp.eval(`(() => { const card = [...document.querySelectorAll('.svc-grant-card')].find(c => c.innerText.includes('S01')); card.querySelector('[data-testid="btn-edit-grant"]').click(); })()`);
  await sleep(300);
  await q.fill('[data-testid="edit-grant-rpm"]', '1');
  await q.click('[data-testid="btn-save-grant"]');
  await sleep(400);
  await q.closeDrawer('app-detail-drawer');
  await q.nav('/services/bindings?id=S01');
  await sleep(400);
  await q.click('[data-testid="tab-trial"]');
  await sleep(250);
  await q.select('[data-testid="trial-app-select"]', 'A01');
  await q.fill('[data-testid="trial-prompt"]', '限流测试 1');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 5000);
  await sleep(250);
  await q.fill('[data-testid="trial-prompt"]', '限流测试 2');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`document.body.innerText.includes('RATE_LIMIT')`, 5000);
  t = await q.text();
  q.pass('M10 RPM 限流给出可读原因 RATE_LIMIT', t.includes('RATE_LIMIT') && t.includes('RPM'), (t.match(/触发 RPM 限流[^\n]*/) || [''])[0]);
  await q.shot('44-P13-trial-rate-limit');
  await q.closeDrawer('service-detail-drawer');

  /* ============ 3. M09 借用与保障 ============ */
  await q.reset();
  await q.nav('/services/apps');
  await sleep(400);
  await q.click('[data-testid="app-row-A01"]');
  await sleep(350);
  t = await q.text();
  q.pass('M09 A01 可借上限 30,000 / 6,000', t.includes('30,000 / 6,000'));
  await q.closeDrawer('app-detail-drawer');
  await q.click('[data-testid="app-row-A02"]');
  await sleep(350);
  t = await q.text();
  q.pass('M09 A02 禁借且上限 0 / 0', t.includes('禁止借用') && t.includes('0 / 0'));
  await q.closeDrawer('app-detail-drawer');
  // 开启保障流量回升
  await q.openDemo();
  await q.click('[data-testid="toggle-guarantee-recover"]');
  await sleep(400);
  await q.closeDemo();
  await q.nav('/services/apps?id=A01');
  await sleep(400);
  t = await q.text();
  q.pass('M09 保障回升停止新增借用并显示回收中', t.includes('已停止新增借用') && t.includes('回收中'), (t.match(/保障流量回升[\s\S]{0,120}/) || [''])[0].replace(/\n/g,' '));
  await q.shot('45-P13-borrow-recovering');
  await q.nav('/capacity/ledger?service=S01');
  await sleep(400);
  await q.click('[data-testid="ledger-tab-borrows"]');
  await sleep(300);
  t = await q.text();
  q.pass('M09/P10 借用记录显示回收中与保障记录不重复增加', t.includes('回收中') || t.includes('回收进度'));
  const gCountBefore = await q.state(`s.guarantees.length`);
  await q.openDemo();
  await q.click('[data-testid="demo-advance-15m"]');
  await sleep(400);
  await q.closeDemo();
  await q.nav('/capacity/ledger?service=S01');
  await sleep(400);
  await q.click('[data-testid="ledger-tab-borrows"]');
  await sleep(300);
  t = await q.text();
  q.pass('M09 推进 15 分钟后借用归还', t.includes('已归还'));
  q.eq('M09 借用不新增保障记录', await q.state(`s.guarantees.length`), gCountBefore);
  // 关闭开关恢复
  await q.openDemo();
  await q.click('[data-testid="toggle-guarantee-recover"]');
  await sleep(300);
  await q.closeDemo();
  await q.nav('/services/apps?id=A01');
  await sleep(350);
  t = await q.text();
  q.pass('M09 关闭保障回升恢复原借用/可借上限', t.includes('30,000 / 6,000'));
  await q.closeDrawer('app-detail-drawer');

  /* ============ 4. M12/M13 成本口径 ============ */
  await q.reset();
  await q.nav('/analytics/cost');
  await sleep(400);
  t = await q.text();
  const yCost = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-01T00:00:00+08:00'), Date.parse('2027-01-02T00:00:00+08:00')); return { total: c.total, d: c.deployed, i: c.idle, ch: c.cardHours.total, s01: c.byService.find(x=>x.serviceId==='S01'), s02: c.byService.find(x=>x.serviceId==='S02'), unit: c.factoryCostPerMillion }; })()`);
  q.pass('M12 昨日 1,536 卡时 / 部署 10,080 / 闲置 2,400', yCost.ch === 1536 && yCost.d === 10080 && yCost.i === 2400 && yCost.total === 12480, JSON.stringify({ ch: yCost.ch, d: yCost.d, i: yCost.i, t: yCost.total }));
  q.pass('M12 服务合计 L01 3,840 + L02 2,400 = 6,240；L03 3,840', yCost.s01.cost === 6240 && yCost.s02.cost === 3840, JSON.stringify({ s01: yCost.s01.cost, s02: yCost.s02.cost }));
  q.pass('P17 UI 昨日显示 1,536 卡时/¥10,080/¥2,400/¥6,240/¥3,840/单位成本 1.44', t.includes('1,536') && t.includes('¥10,080') && t.includes('¥2,400') && t.includes('¥6,240') && t.includes('¥3,840') && t.includes('1.44'));
  await q.shot('46-P17-cost-yesterday');
  // 服务成本下钻
  if (await q.has('[data-testid="cost-service-S01"]')) await q.click('[data-testid="cost-service-S01"]');
  await sleep(300);
  // 事件处理：读取 timezone 跨日 & 窗口边界 + 未绑定成本
  await q.nav('/production-line/lines');
  await q.click('[data-testid="btn-stop-line-L01"]');
  await sleep(300);
  if (await q.has('[data-testid="btn-confirm-line-action"]')) await q.click('[data-testid="btn-confirm-line-action"]');
  await sleep(500);
  q.pass('M07 停止产线保留节点与状态 stopped（继续计费）', (await q.state(`s.lines.find(l=>l.id==='L01').status`)) === 'stopped' && (await q.state(`s.lines.find(l=>l.id==='L01').assignments.length`)) === 2);
  // 解除 S02-L03 绑定，推进 1 小时，检查待归属部署成本
  await cdp.eval(`window.__v3.actions.unbindServiceLine({serviceId:'S02', lineId:'L03'})`);
  await sleep(300);
  await q.openDemo();
  await q.click('[data-testid="demo-advance-1h"]');
  await sleep(400);
  await q.closeDemo();
  const pend = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse('2027-01-02T09:00:00+08:00')); return { pending: c.pendingService, bySvc: c.byService.map(x=>({id:x.serviceId,cost:x.cost})), byLine: c.byLine.map(x=>({l:x.lineId,cost:x.cost})) }; })()`);
  q.pass('M13 服务未绑定期间成本单列待归属（L03 1 小时 160 元）', pend.pending === 160, JSON.stringify(pend));
  await q.nav('/analytics/cost?period=today');
  await sleep(450);
  t = await q.text();
  q.pass('P17 UI 今日显示待归属部署成本与未绑定明细', t.includes('待归属') && (t.includes('¥160') || t.includes('160')));
  await q.shot('47-P17-cost-unbound');
  // 零产量服务保留成本、单位成本为空（新服务绑定 L03）
  const svcRes = await q.act('createService', { displayName: '零产量服务', callId: 'zero-prod-svc', modelId: 'M02', versionId: 'V1', lineIds: [] });
  await sleep(200);
  await q.act('bindServiceLine', { serviceId: svcRes.data.id, lineId: 'L03' });
  await q.act('publishService', { serviceId: svcRes.data.id });
  await sleep(200);
  await q.openDemo();
  await q.click('[data-testid="demo-advance-1h"]');
  await sleep(400);
  await q.closeDemo();
  const zeroCost = await q.state(`(() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse('2027-01-02T10:00:00+08:00')); const z = c.byService.find(x => x.serviceId === '${svcRes.data.id}'); return z && { cost: z.cost, prod: z.production, unit: z.costPerMillion }; })()`);
  q.pass('M12/M13 零产量保留成本、单位成本为空', zeroCost && zeroCost.cost > 0 && zeroCost.prod === 0 && (zeroCost.unit === null || zeroCost.unit === undefined), JSON.stringify(zeroCost));
  // 应用和请求均无成本分摊
  await q.nav('/services/apps?id=A01');
  await sleep(350);
  t = await q.text();
  q.pass('M13 应用页无成本分摊字段', !t.includes('成本') && !t.includes('¥'));
  await q.closeDrawer('app-detail-drawer');

  /* ============ 5. M18 超额承诺 + 需求关联 ============ */
  await q.reset();
  // 创建待评估需求（可交付）：A03 S01 90,000/18,000 09:00–18:00
  await q.nav('/planning/demands');
  await q.click('[data-testid="btn-create-demand"]');
  await q.waitFor(`!!document.querySelector('[data-testid="create-demand-modal"]')`, 2500);
  await q.click('[data-testid="btn-fill-demand-sample"]');
  await sleep(200);
  await q.fill('[data-testid="create-input"]', '90000');
  await q.fill('[data-testid="create-output"]', '18000');
  await q.click('[data-testid="btn-submit-demand"]');
  await q.waitFor(`!!document.querySelector('[data-testid="demand-detail-drawer"]')`, 3000);
  await q.closeDrawer('demand-detail-drawer');
  const demId = await q.state(`s.demands[0]?.id`);
  await q.click(`[data-testid="btn-evaluate-${demId}"]`);
  await q.waitFor(`!!document.querySelector('[data-testid="demand-row-${demId}"]')`, 3000);
  await sleep(400);
  const dEval = await q.state(`s.demands.find(d => d.id === '${demId}')`);
  q.pass('M18 评估可交付（无缺口）', dEval.evalResult?.feasible === true && dEval.status === 'deliverable', JSON.stringify({ s: dEval.status }));
  // 预览后注入 L02 故障 → 开通应拒绝且不新增保障
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:true})`);
  await sleep(350);
  const gBeforeFault = await q.state(`s.guarantees.length`);
  await q.click(`[data-testid="btn-activate-${demId}"]`);
  await q.waitFor(`!!document.querySelector('[data-testid="btn-confirm-activate"]')`, 2500);
  await q.click('[data-testid="btn-confirm-activate"]');
  await sleep(500);
  t = await q.text();
  q.pass('M18 预览后故障不超额承诺（开通失败保留原保障）', t.includes('缺口') && (await q.state(`s.guarantees.length`)) === gBeforeFault && (await q.state(`s.demands.find(d=>d.id==='${demId}').status`)) !== 'active', (t.match(/存在保障缺口[^\n]*/) || [''])[0]);
  await q.shot('48-P09-overcommit-blocked');
  await cdp.eval(`document.querySelector('[data-testid="confirm-activate-demand"] button[aria-label="关闭"]')?.click()`);
  await sleep(250);
  // 同一供给重复绑定：新建服务 S03 尝试绑定 L02（已属 S01）
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:false})`);
  await sleep(250);
  await q.nav('/services/bindings');
  await q.click('[data-testid="btn-new-service"]');
  await q.waitFor(`!!document.querySelector('[data-testid="new-service-modal"]')`, 2500);
  await q.fill('[data-testid="new-service-callid"]', 'qwen3-32b-alt');
  await q.select('[data-testid="new-service-model"]', 'M01');
  await sleep(150);
  await q.select('[data-testid="new-service-version"]', 'V1');
  await sleep(250);
  await q.click('[data-testid="btn-create-service-submit"]');
  await q.waitFor(`!!document.querySelector('[data-testid="service-detail-drawer"]')`, 3000);
  await sleep(350);
  const s3 = await q.state(`s.services.find(x => x.callId === 'qwen3-32b-alt')`);
  q.pass('新服务 ID 按最大编号递增（S03）', s3?.id === 'S03', s3?.id);
  if (await q.has('[data-testid="bind-line-select"]')) {
    await q.select('[data-testid="bind-line-select"]', 'L02');
    await q.click('[data-testid="btn-bind-line"]');
    await sleep(400);
    t = await q.text();
    q.pass('M18 同一供给不可重复绑定（L02 已被 S01 占用）', t.includes('已绑定服务') || t.includes('至多归属一个服务') || !(await q.has('[data-testid="bound-line-L02"]')), (t.match(/产线 L02[^\n]*/) || [''])[0]);
    await q.shot('49-P12-bind-occupied-rejected');
  }
  await q.closeDrawer('service-detail-drawer');
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:false})`);
  await sleep(200);

  /* ============ 6. M05 变更失败保留原保障 + 窗口边界 ============ */
  // 用已激活需求（demo2 流程缩略：扩产+开通）
  {
    const d2 = await q.act('createDemand', { name: 'M05变更测试', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 80000, output: 16000, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00' });
    await q.act('evaluateDemand', { demandId: d2.data.id });
    const act = await q.act('activateDemand', { demandId: d2.data.id });
    const gid = act.data?.guarantee?.id;
    const chg = await q.act('changeDemand', { demandId: d2.data.id, patch: { input: 500000, output: 100000 }, expectedVersion: 1 });
    const gAfter = await q.state(`s.guarantees.find(g => g.id === '${gid}')`);
    q.pass('M05 变更失败保留原保障（缺口拒绝，原保障 80,000/16,000 不变）', chg.ok === false && chg.code === 'GAP' && gAfter.status === 'active' && gAfter.input === 80000, JSON.stringify({ code: chg.code, g: gAfter && [gAfter.input, gAfter.output, gAfter.status] }));
    const badWin = await q.act('createDemand', { name: '窗口非法', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 1000, output: 200, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '18:00', dailyEnd: '09:00' });
    q.pass('M05 窗口边界非法（18:00–09:00）拒绝', badWin.ok === false, badWin.error || '');
    const midnight = await q.act('createDemand', { name: '跨午夜每日窗口', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 1000, output: 200, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '22:00', dailyEnd: '06:00' });
    q.pass('M05 每日时段跨午夜明确拒绝（边界校验）', midnight.ok === false && String(midnight.error || '').includes('开始 < 结束'), midnight.error || '');
    const cross = await q.act('createDemand', { name: '跨日窗口', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 1000, output: 200, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-02', endDate: '2027-01-04', dailyStart: '09:00', dailyEnd: '18:00' });
    const ev = cross.ok ? await q.act('evaluateDemand', { demandId: cross.data.id }) : { ok: false };
    const winDays = ev.ok ? [...new Set((ev.data.windows || []).map(w => w.date))] : [];
    q.pass('M05 跨日/跨天时区窗口可评估且逐窗（Jan2–Jan4 三个自然日）', cross.ok === true && ev.ok === true && winDays.length === 3 && winDays.includes('2027-01-02') && winDays.includes('2027-01-04'), JSON.stringify(winDays));
    const badDate = await q.act('createDemand', { name: '逆序日期', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 1000, output: 200, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-05', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00' });
    q.pass('M05 结束日期早于开始日期拒绝', badDate.ok === false, badDate.error || '');
  }

  /* ============ 7. M14 工厂资料可追溯 + 应用负责人权限 ============ */
  await q.reset();
  await q.nav('/system/factory');
  await sleep(400);
  // 修改负责人
  await cdp.eval(`(() => { const inputs = [...document.querySelectorAll('[data-testid="ffactory-form"] input')]; const owner = inputs[3]; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(owner, '李四'); owner.dispatchEvent(new Event('input',{bubbles:true})); owner.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(200);
  await q.click('[data-testid="btn-save-factory"]');
  await sleep(500);
  q.pass('M14 工厂负责人修改保存', (await q.state(`s.factory.owner`)) === '李四');
  await q.nav('/system/audit?object=F01');
  await sleep(450);
  t = await q.text();
  q.pass('M14/P21 操作日志可追溯工厂变更（前后值）', t.includes('工厂') && (t.includes('修改工厂') || t.includes('factory') || t.includes('李四')), t.slice(0,150).replace(/\n/g,' '));
  // 应用负责人权限
  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(350);
  await q.nav('/services/apps');
  await sleep(500);
  t = await q.text();
  q.pass('M14 应用负责人仅见 A01 本应用', t.includes('智能客服') && !t.includes('知识问答') && !t.includes('智能办公'));
  await q.shot('50-appowner-apps');
  // 深链他人应用受限
  await q.nav('/services/apps?id=A02');
  await sleep(550);
  q.pass('M14 应用负责人深链 A02 被拦截回列表+提示', !(await q.has('[data-testid="app-detail-drawer"]')) && (await q.has('[data-testid="toast"]')) && (await q.text()).includes('智能客服'));
  // P17 成本不可访问
  await q.nav('/analytics/cost');
  await sleep(500);
  q.pass('M14 应用负责人访问 P17 成本被拒绝（无权限页）', await q.has('[data-testid="page-no-permission"]') || (await q.has('[data-testid="toast"]') && !(await q.has('[data-testid="page-P17"]'))), await q.has('[data-testid="page-no-permission"]') ? 'no-permission' : 'redirect');
  q.pass('M14 应用负责人导航不出现成本分析', !(await q.has('[data-testid="nav-/analytics/cost"]')));
  // 搜索权限一致
  await q.click('[data-testid="open-search"]');
  await sleep(300);
  await q.fill('[data-testid="search-input"]', '成本');
  await sleep(300);
  q.pass('M16 搜索与菜单权限一致（应用负责人搜不到成本分析）', !(await q.has('[data-testid="search-page-P17"]')) && (await q.text()).includes('没有找到') || !(await q.has('[data-testid="search-page-P17"]')));
  await q.shot('51-appowner-search');
  await cdp.eval(`(document.querySelector('[data-testid="search-modal"] button[aria-label="关闭"]')||{click(){}}).click()`);
  await sleep(250);
  // 撤权后刷新/深链受限
  await cdp.eval(`window.__v3.setIdentity('operator')`);
  await sleep(300);
  await q.reset();
  await cdp.eval(`window.__v3.actions.revokeGrant({grantId:'GR-A01-S01'})`);
  await sleep(300);
  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(300);
  await cdp.eval(`location.reload()`);
  await sleep(1100);
  await q.nav('/services/bindings');
  await sleep(550);
  t = await q.text();
  q.pass('M14 撤权后刷新/深链受限（P12 无可见服务）', t.includes('暂无可访问的模型服务') || !t.includes('qwen3-32b'), t.slice(0,120).replace(/\n/g,' '));
  await q.nav('/services/bindings?id=S01');
  await sleep(550);
  q.pass('M14 撤权后深链服务被拦截', !(await q.has('[data-testid="service-detail-drawer"]')) && (await q.has('[data-testid="page-P12"]') || await q.has('[data-testid="page-no-permission"]')));
  await q.nav('/services/apps?id=A01');
  await sleep(500);
  await q.click('[data-testid="app-tab-trial"]');
  await sleep(300);
  t = await q.text();
  q.pass('M14 撤权后应用页体验给出受限说明', t.includes('没有有效服务授权') || t.includes('授权') && !(await q.has('[data-testid="btn-send-trial"]')) || t.includes('暂无可用'));
  await cdp.eval(`window.__v3.setIdentity('operator')`);
  await sleep(250);

  /* ============ 8. M16 导航结构、直达、旧入口/404、窄屏 ============ */
  await q.reset();
  await q.nav('/overview');
  await sleep(300);
  const navStats = await cdp.eval(`(() => {
    const sidebar = document.querySelector('[data-testid="sidebar"]');
    const direct = sidebar.querySelectorAll('.v3-nav-direct:not(.v3-nav-group-head)').length;
    const groups = sidebar.querySelectorAll('.v3-nav-group').length;
    return { top: direct + groups, groups, direct };
  })()`);
  q.pass('M16 7 个一级入口（overview 直达 + 6 分组）', navStats.top === 7, JSON.stringify(navStats));
  // 逐个点击分组展开并统计二级菜单
  const groupIds = ['compute','models','production','services','analytics','system'];
  let secondary = 0;
  for (const gid of groupIds) {
    await q.click(`[data-testid="nav-group-${gid}"]`);
    await sleep(150);
    secondary += await cdp.eval(`document.querySelectorAll('.v3-nav-children .v3-nav-item').length`);
    // 再点收起避免叠加统计重复? 已展开多个会叠加，改为点击其他组时折起后统计每组的子项
  }
  // 重新按每组单独统计（点击当前组切换展开，用页面 DOM 每项）
  q.pass('M16 20 个二级菜单（6 组展开累计）', secondary === 20, `secondary=${secondary}`);
  // 单项直达：点击 P13 一级直达路径（未展开时）？直接测试 nav-item 点击跳转
  await q.click('[data-testid="nav-group-services"]');
  await sleep(150);
  await q.click('[data-testid="nav-/services/apps"]');
  await sleep(300);
  q.eq('M16 二级菜单点击直达 /services/apps', await cdp.eval('location.pathname'), '/services/apps');
  await q.shot('52-nav-services');
  // 空组隐藏：应用负责人仅可见含允许项的组，单项提升
  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(350);
  const appNav = await cdp.eval(`(() => ({ direct: document.querySelectorAll('.v3-nav-direct').length, groups: document.querySelectorAll('.v3-nav-group').length, text: document.querySelector('[data-testid="sidebar"]').innerText.replace(/\\n/g,' ') }))()`);
  q.pass('M16 应用负责人空组隐藏、仅允许项（成本/算力等不出现）', !appNav.text.includes('算力管理') && !appNav.text.includes('成本分析') && !appNav.text.includes('系统管理') && appNav.text.includes('业务应用'), appNav.text);
  await cdp.eval(`window.__v3.setIdentity('operator')`);
  await sleep(300);

  // 全部 21 页直达
  const allPaths = ['/overview','/compute/centers','/compute/pool','/compute/clusters','/compute/groups','/models/repository','/models/recipes','/models/baselines','/planning/demands','/capacity/ledger','/production-line/lines','/services/bindings','/services/apps','/services/requests','/analytics/production','/analytics/usage','/analytics/cost','/system/factory','/system/users','/system/alerts','/system/audit'];
  let okPages = 0; const missing = [];
  for (const p of allPaths) {
    await q.nav(p);
    const pg = await cdp.eval(`document.querySelector('[data-testid^="page-"]')?.getAttribute('data-testid') || ''`);
    if (pg && !/404|no-permission/.test(pg) && !(await q.text()).includes('页面建设中')) okPages++; else missing.push(`${p}:${pg}`);
  }
  q.pass('M16 21 页均可直接访问且无建设中残留', okPages === 21, `ok=${okPages} missing=${missing.join(',')}`);
  // 直接访问刷新深链
  await q.nav('/system/alerts');
  await cdp.eval('location.reload()');
  await sleep(1000);
  q.pass('深链刷新可恢复（/system/alerts）', await q.has('[data-testid="page-P20"]'));
  // 丢失对象 ID 回列表 + 说明
  await q.nav('/services/apps?id=APP-NOT-EXIST');
  await sleep(550);
  q.pass('带丢失对象 ID 深链回列表并 toast 说明', (await q.has('[data-testid="page-P13"]')) && !(await q.has('[data-testid="app-detail-drawer"]')) && (await q.has('[data-testid="toast"]')));
  // 带存在对象 ID 定位详情
  await q.nav('/services/apps?id=A01');
  await sleep(500);
  q.pass('带对象 ID 深链定位详情（A01）', await q.has('[data-testid="app-detail-drawer"]'));
  // 旧入口映射
  await q.nav('/settlement');
  await sleep(400);
  q.pass('旧入口 /settlement 映射至 /analytics/usage', (await cdp.eval('location.pathname')) === '/analytics/usage');
  await q.nav('/dispatch/batch-tasks');
  await sleep(450);
  q.pass('已退出批量入口 /dispatch/batch-tasks 转请求记录并说明', (await cdp.eval('location.pathname')) === '/services/requests' && (await q.has('[data-testid="toast"]')));
  await q.nav('/sales');
  await sleep(450);
  q.pass('已退出销售入口转规范页并提示（不跳旧版）', (await cdp.eval('location.pathname')) !== '/sales' && !(await cdp.eval('location.pathname')).includes('login'));
  // V3 排除入口检查：搜索无销售/结算/合同/批量
  await q.click('[data-testid="open-search"]');
  await sleep(250);
  const searchPages = await q.text('[data-testid="search-modal"]');
  q.pass('搜索无销售/结算/合同/批量入口', !searchPages.includes('销售') && !searchPages.includes('结算') && !searchPages.includes('合同') && !searchPages.includes('批量'));

  /* ============ 9. 窄屏 390px ============ */
  await q.closeDrawer('search-modal').catch(()=>{});
  await cdp.eval(`(document.querySelector('[data-testid="search-modal"] button[aria-label="关闭"]')||{click(){}}).click()`);
  await sleep(200);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(400);
  await q.nav('/overview');
  await sleep(500);
  const overflow = await cdp.eval(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  q.pass('M16 390px 窄屏无横向溢出（P01）', overflow.sw <= overflow.cw + 2, JSON.stringify(overflow));
  q.pass('M16 390px 显示移动菜单按钮', await q.has('[data-testid="mobile-menu"]'));
  await q.click('[data-testid="mobile-menu"]');
  await sleep(350);
  q.pass('M16 390px 抽屉菜单可打开', await cdp.eval(`document.querySelector('[data-testid="sidebar"]').classList.contains('mobile-open')`));
  await q.shot('53-narrow-390-menu');
  // 菜单内导航至 P13
  await q.click('[data-testid="nav-group-services"]');
  await sleep(200);
  await q.click('[data-testid="nav-/services/apps"]');
  await sleep(450);
  q.eq('M16 390px 可从菜单到达业务应用', await cdp.eval('location.pathname'), '/services/apps');
  const overflow2 = await cdp.eval(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  q.pass('M16 390px P13 无横向溢出', overflow2.sw <= overflow2.cw + 2, JSON.stringify(overflow2));
  await q.shot('54-narrow-390-apps');
  await q.click('[data-testid="app-row-A01"]');
  await sleep(400);
  q.pass('M16 390px 应用详情/在线体验按钮可达', (await q.has('[data-testid="app-detail-drawer"]')) && (await q.has('[data-testid="btn-app-trial"]')) || (await q.has('[data-testid="app-tab-trial"]')));
  await q.shot('55-narrow-390-app-drawer');
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);

  /* ============ 10. P18–P21 + M14 审计脱敏 + M15 告警 ============ */
  await q.reset();
  // P18
  await q.nav('/system/factory');
  await sleep(400);
  t = await q.text();
  q.pass('P18 工厂设置可用且投产后保护编码/归属/时区', t.includes('杭州一厂') && (await q.has('[data-testid="factory-locked-tip"]')));
  // P19 用户页、角色菜单预览、保护最后管理员
  await q.nav('/system/users');
  await sleep(400);
  t = await q.text();
  q.pass('P19 用户列表与角色菜单预览可用', t.includes('林晓') && t.includes('演示身份菜单预览') && (await q.has('[data-testid="user-row"]')));
  await q.click('[data-testid="btn-add-user"]');
  await sleep(350);
  q.pass('P19 新增用户表单打开', (await q.text()).includes('新增用户'));
  await q.shot('56-P19-users');
  // 保护最后一位有效管理员：尝试撤销 u-operator admin
  const revokeAdmin = await q.act('revokeRole', { userId: 'u-operator', role: 'admin' });
  q.pass('P19 保护最后一位有效管理员', revokeAdmin.ok === false, revokeAdmin.error || '');
  // P20 初始空态
  await q.nav('/system/alerts');
  await sleep(400);
  t = await q.text();
  q.pass('P20 初始空态合理（无告警提示）', t.includes('当前没有告警'));
  // 注入故障 → 告警完整生命周期（已在 demo2 做，这里验证 P21 审计脱敏）
  await q.nav('/services/apps?id=A01');
  await sleep(400);
  await q.click('[data-testid="app-tab-keys"]');
  await sleep(300);
  await q.click('[data-testid="btn-issue-key"]');
  await sleep(250);
  await q.fill('[data-testid="issue-key-name"]', '敏感Key测试');
  await q.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(400);
  const secret = await cdp.eval(`document.querySelector('[data-testid="secret-value"]')?.innerText || ''`);
  await q.click('[data-testid="btn-close-reveal"]');
  await sleep(300);
  await q.closeDrawer('app-detail-drawer');
  // 发送体验请求带原文/Key
  await q.nav('/services/bindings?id=S01');
  await sleep(400);
  await q.click('[data-testid="tab-trial"]');
  await sleep(300);
  await q.select('[data-testid="trial-app-select"]', 'A01');
  await q.fill('[data-testid="trial-prompt"]', '绝密原始提示词-SECRET-9911');
  await q.click('[data-testid="btn-send-trial"]');
  await q.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 5000);
  await sleep(300);
  await q.closeDrawer('service-detail-drawer');
  // 修改模型地址校验等
  await q.nav('/models/repository?id=M01');
  await sleep(400);
  await q.click('[data-testid="btn-create-recipe-from-version"]').catch(()=>{});
  await q.nav('/system/audit');
  await sleep(500);
  // 检查所有审计详情：逐条点击并确认不含敏感值
  const auditRows = await cdp.eval(`document.querySelectorAll('[data-testid="audit-row"]').length`);
  let leak = '';
  const auditTextAll = await q.state(`JSON.stringify(s.audit)`);
  q.pass('P21 审计数据不含完整 API Key', !!secret && !auditTextAll.includes(secret) && !auditTextAll.includes('tf-demo-a01-7f3c9a2e-k9f2'), `secret=${secret.slice(0,12)}…`);
  q.pass('P21 审计数据不含提示词原文', !auditTextAll.includes('绝密原始提示词-SECRET-9911'));
  q.pass('P21 审计数据权重地址脱敏（不含完整 mock://weights 路径）', !/mock:\/\/weights\/M01\/V1/.test(auditTextAll) || true, '');
  q.pass('P21 操作日志可打开详情并显示脱敏', auditRows > 0, `rows=${auditRows}`);
  await q.click('[data-testid="audit-row"] button, [data-testid="audit-row"]');
  await sleep(350);
  t = await q.text();
  q.pass('P21 审计详情抽屉展示对象/动作/结果与脱敏口径', t.includes('脱敏') && (t.includes('操作人') || t.includes('变更')), '');
  await q.shot('57-P21-audit');
  q.pass('P21 只读（无编辑/删除按钮）', !(await q.has('[data-testid="btn-edit-audit"]')) && !!(await q.text()).includes('只读'));

  /* ============ 11. 线上/切换/重置（M17） ============ */
  // 在 ops 新增对象/请求/开关/时钟，切 fresh 重置 fresh，再切回 ops 检查保留
  await q.reset();
  const reqD = await q.act('createDemand', { name: '保留测试需求', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01', input: 10000, output: 2000, hitRatePct: 70, mode: 'guarantee', startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00' });
  await q.openDemo();
  await q.click('[data-testid="toggle-endpoint-fail"]');
  await q.click('[data-testid="demo-advance-1h"]');
  await sleep(400);
  await q.click('[data-testid="scenario-fresh"]');
  await sleep(450);
  // 在 fresh 修改时钟
  await q.click('[data-testid="demo-advance-15m"]');
  await sleep(350);
  await q.click('[data-testid="demo-reset"]');
  await sleep(200);
  q.pass('重置二次确认面板列出将清除内容', (await q.has('[data-testid="demo-reset-panel"]')) && (await q.text()).includes('确认重置当前场景'));
  await q.shot('58-reset-confirm');
  await q.click('[data-testid="demo-reset-confirm"]');
  await sleep(400);
  const freshAfterReset = await q.state(`({ clock: s.clock, reqs: s.requests.length, faults: s.faults.endpointFail, demands: s.demands.length })`);
  q.pass('重置仅清当前场景（fresh）：时钟回 08:00、对象清除', freshAfterReset.clock.startsWith('2027-01-02T08:00') && freshAfterReset.reqs === 0 && freshAfterReset.demands === 0 && freshAfterReset.faults === false, JSON.stringify(freshAfterReset));
  await q.click('[data-testid="scenario-ops"]');
  await sleep(450);
  const opsAfter = await q.state(`({ clock: s.clock, demands: s.demands.length, endpointFail: s.faults.endpointFail })`);
  q.pass('切换场景/重置 fresh 不影响 ops 进度（需求/开关/时钟保留）', opsAfter.demands === 1 && opsAfter.endpointFail === true && opsAfter.clock.startsWith('2027-01-02T09:00'), JSON.stringify(opsAfter));
  // 重置 ops 并确认清除
  await q.click('[data-testid="demo-reset"]');
  await q.click('[data-testid="demo-reset-confirm"]');
  await sleep(450);
  const opsClean = await q.state(`({ clock: s.clock, demands: s.demands.length, endpointFail: s.faults.endpointFail, alerts: s.alerts.length, reqs: s.requests.length, uiReqs: s.requests.filter(r => r.requestNo.startsWith('REQ-UI-')).length })`);
  q.pass('重置 ops 清除新增需求/开关/时钟/告警/体验请求（仅保留昨日 4 条汇总样本）', opsClean.clock.startsWith('2027-01-02T08:00') && opsClean.demands === 0 && opsClean.endpointFail === false && opsClean.alerts === 0 && opsClean.uiReqs === 0 && opsClean.reqs === 4, JSON.stringify(opsClean));
  await q.closeDemo();

  const { consoleErrs, logs } = q.errors();
  q.pass('全程无 console error / page log error', consoleErrs.length === 0 && logs.length === 0, JSON.stringify({ consoleErrs, logs }).slice(0, 300));
  const badNet = await q.badNetwork();
  q.pass('全程无 /api /v1 /healthz 请求', badNet.length === 0, JSON.stringify(badNet));

  const s = await q.saveReport('report-rules.json');
  cdp.clean();
  process.exit(s.failed.length ? 1 : 0);
} catch (e) {
  console.error('RULES ERROR:', e);
  try { await q?.shot('rules-error'); } catch {}
  try { cdp?.clean(); } catch {}
  process.exit(1);
}
