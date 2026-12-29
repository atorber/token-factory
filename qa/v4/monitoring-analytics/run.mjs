// Token 工厂 V4.0 · 监控分析 Track（P18–P28 + mock/ops.ts）定向验证。
// 真实 headless Chrome（CDP）。运行：TF_BASE=http://127.0.0.1:18394 node qa/v4/monitoring-analytics/run.mjs
import { launch, newTab, sleep, BASE } from '../../../web/tests/browser/cdp.mjs';

const port = Number(process.env.QA_PORT || 9455);
const results = [];
const pass = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 300) : ''}`);
};
const near = (a, b, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol;

const browser = launch({ port });
let cdp;
const sleepMs = (ms) => sleep(ms);
const nav = async (path) => {
  await cdp.navigate(`${BASE}${path}`);
  await sleepMs(550);
};
const text = async (sel = 'body') => cdp.eval(`(document.querySelector(${JSON.stringify(sel)}) || document.body).innerText`);
const click = async (sel) => {
  const ok = await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  await sleepMs(220);
  return ok;
};
const clickText = async (t, scope = 'button') => {
  const ok = await cdp.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(scope)})].find(x => (x.textContent || '').trim().includes(${JSON.stringify(t)})); if (!el) return false; el.click(); return true; })()`);
  await sleepMs(220);
  return ok;
};
const fill = async (sel, value) => {
  const ok = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleepMs(150);
  return ok;
};
const stateExpr = (expr) => cdp.eval(`(() => { const s = window.__v4.getState(); return ${expr}; })()`);

try {
  await sleepMs(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try {
      cdp = await newTab(port);
    } catch {
      await sleepMs(300);
    }
  }
  if (!cdp) throw new Error('CDP 启动失败');

  await cdp.navigate(`${BASE}/overview`);
  await sleepMs(600);
  pass('window.__v4 与自检钩子可用', await cdp.eval('!!window.__v4 && typeof window.__v4SelfCheck === "function"'));

  // 1. 自检（共享基线）
  const selfCheck = await cdp.eval('window.__v4SelfCheck()');
  pass('__v4SelfCheck() 全部通过', selfCheck && selfCheck.failed === 0 && selfCheck.passed === selfCheck.total, `passed=${selfCheck?.passed}/${selfCheck?.total}`);
  if (selfCheck?.failed) {
    for (const r of selfCheck.results.filter((x) => !x.pass)) console.log('  SELFCHECK FAIL:', r.name, '::', r.detail);
  }

  // 2. ops 场景下 P18–P28 逐页可达
  await cdp.eval('window.__v4.setRole("admin"); window.__v4.switchScenario("ops"); window.__v4.resetScenario("ops")');
  await sleepMs(400);
  const pages = [
    ['/monitoring/compute', 'P18', '算力监控'],
    ['/monitoring/clusters', 'P19', '集群监控'],
    ['/monitoring/lines', 'P20', '生产线监控'],
    ['/monitoring/products', 'P21', '产品线监控'],
    ['/monitoring/gateway', 'P22', '网关监控'],
    ['/monitoring/alerts', 'P23', '告警中心'],
    ['/analytics/production', 'P24', '生产分析'],
    ['/analytics/efficiency', 'P25', '效率分析'],
    ['/analytics/quality', 'P26', '质量分析'],
    ['/analytics/cost', 'P27', '成本分析'],
    ['/analytics/customers', 'P28', '客户分析'],
  ];
  let reach = 0;
  const reachProblems = [];
  for (const [path, id, title] of pages) {
    await nav(path);
    const info = await cdp.eval(`(() => {
      const root = document.querySelector('[data-testid="page-${id}"]');
      const h1 = document.querySelector('.v4-page-title')?.innerText || '';
      const len = (document.querySelector('[data-testid="v4-content"]')?.innerText || '').trim().length;
      return { has: !!root, h1, len, err: !!document.querySelector('[data-testid="page-error"]') };
    })()`);
    if (info.has && info.h1 === title && info.len > 120 && !info.err) reach += 1;
    else reachProblems.push(`${id}: ${JSON.stringify(info)}`);
  }
  pass('P18–P28 共 11 页在 ops 场景可达且非空', reach === 11, `reachable=${reach}/11 ${reachProblems.join(' | ')}`);

  // 3. P18 算力监控：样本覆盖、单卡故障 / 换卡 / 告警联动
  await nav('/monitoring/compute');
  let t = await text();
  pass('P18 显示实时快照时刻与覆盖率/缺测说明', t.includes('实时快照 08:00') && (t.includes('监控覆盖') || t.includes('缺测')));
  await clickText('单卡列表');
  await sleepMs(250);
  const hasCardRow = await cdp.eval('!!document.querySelector(\'[data-testid="p18-card-table"]\')');
  pass('P18 单卡列表可切换并展示单卡监控指标', hasCardRow, t.slice(0, 80));
  // 注入 CARD-AS01-1 单卡故障
  const faultClicked = await click('[data-testid="p18-fault-CARD-AS01-1"]');
  await sleepMs(350);
  const afterCardFault = await stateExpr(`({
    cardHealth: s.cards.find(c => c.id === 'CARD-AS01-1')?.health,
    cardStatus: s.cards.find(c => c.id === 'CARD-AS01-1')?.status,
    fault: s.faults.find(f => f.targetType === 'card' && f.targetId === 'CARD-AS01-1' && f.status === 'active') || null,
    alert: s.alerts.find(a => a.ruleId === 'R-CARD-FAULT' && a.objectId === 'CARD-AS01-1') || null,
    l02Effective: (() => { const l = s.productionLines.find(x => x.id === 'L02'); return l ? window.__v4.selectors.lineCapacityDetailAt(s, l, s.clock).effective : null; })(),
  })`);
  pass('P18 单卡故障入口可用：故障归原卡并生成 R-CARD-FAULT 告警', faultClicked && afterCardFault.cardHealth === '故障' && afterCardFault.fault && afterCardFault.alert && afterCardFault.alert.status === '待确认', JSON.stringify({ c: afterCardFault.cardHealth, a: afterCardFault.alert?.id, eff: afterCardFault.l02Effective }));
  pass('单卡故障按最小完整单元降级 L02 有效产能（80k/16k → 40k/8k）', near(afterCardFault.l02Effective?.in, 40000) && near(afterCardFault.l02Effective?.out, 8000), JSON.stringify(afterCardFault.l02Effective));
  const cardAlertId = afterCardFault.alert?.id;
  const blockedBeforeRecover = await stateExpr(`(() => { try { window.__v4.actions.closeAlert(${JSON.stringify(cardAlertId || '')}, '未恢复提前关闭'); return 'allowed'; } catch (e) { return e.message; } })()`);
  pass('恢复前不允许关闭隐藏异常（待确认告警 closeAlert 被拒绝）', String(blockedBeforeRecover).includes('尚未恢复'), blockedBeforeRecover);
  // 换卡
  const replaceClicked = await click('[data-testid="p18-replace-CARD-AS01-1"]');
  await sleepMs(400);
  const afterReplace = await stateExpr(`({
    oldCard: s.cards.find(c => c.id === 'CARD-AS01-1') || null,
    nodeCards: s.nodes.find(n => n.id === 'AS01')?.cardIds || [],
    newCard: s.cards.find(c => c.replacedFrom === 'CARD-AS01-1') || null,
    alert: s.alerts.find(a => a.id === ${JSON.stringify(cardAlertId || '')}) || null,
    l02Effective: (() => { const l = s.productionLines.find(x => x.id === 'L02'); return l ? window.__v4.selectors.lineCapacityDetailAt(s, l, s.clock).effective : null; })(),
  })`);
  pass('P18 换卡：原卡历史保留、同槽位新卡登记、容量恢复', replaceClicked && afterReplace.oldCard && afterReplace.oldCard.health === '故障' && afterReplace.newCard && afterReplace.newCard.replacedFrom === 'CARD-AS01-1' && afterReplace.nodeCards.includes(afterReplace.newCard.id) && !afterReplace.nodeCards.includes('CARD-AS01-1') && near(afterReplace.l02Effective?.in, 80000), JSON.stringify({ newId: afterReplace.newCard?.id, eff: afterReplace.l02Effective }));
  pass('换卡满足恢复条件：R-CARD-FAULT 自动恢复', afterReplace.alert && afterReplace.alert.status === '已恢复' && !!afterReplace.alert.recoveredAt, JSON.stringify({ status: afterReplace.alert?.status, at: afterReplace.alert?.recoveredAt }));

  // 4. P23 告警：领取→恢复前禁止关闭→关闭填写原因→历史可查（单卡告警）
  await nav('/monitoring/alerts');
  await cdp.eval('window.__v4.setRole("operator")');
  await sleepMs(250);
  await nav('/monitoring/alerts');
  t = await text();
  pass('P23 当前告警列表含单卡告警、等级、影响范围、开始时间、次数、处理人、持续时长字段', t.includes('单卡故障 AS01 · 槽位 1') && t.includes('影响客户') && t.includes('未领取') && t.includes('次数'));
  await click(`[data-testid="p23-view-${cardAlertId}"]`);
  await sleepMs(250);
  // 已恢复后关闭（UI 流程）
  await click(`[data-testid="p23-close-${cardAlertId}"]`);
  await sleepMs(250);
  await fill('[data-testid="p23-close-reason"]', '换卡完成并通过复验，单卡恢复，记录原因后关闭');
  await click('[data-testid="p23-close-submit"]');
  await sleepMs(350);
  const closedState = await stateExpr(`(() => { const a = s.alerts.find(x => x.id === ${JSON.stringify(cardAlertId)}); return a ? { status: a.status, resolution: a.resolution, closedAt: a.closedAt, assignee: a.assignee, timeline: a.timeline.map(t => t.action) } : null; })()`);
  pass('P23 已恢复告警填写处置结论后关闭并记录时间线', closedState && closedState.status === '已关闭' && closedState.resolution.includes('记录原因') && !!closedState.closedAt && closedState.timeline.includes('关闭'), JSON.stringify(closedState));
  await clickText('历史告警', 'button');
  await sleepMs(250);
  t = await text();
  pass('P23 历史标签可查已关闭告警与处置结论', t.includes('单卡故障 AS01 · 槽位 1') || t.includes('记录原因后关闭'));

  // 5. P23 规则：字段、启停、评估、新建规则、视图只读
  await clickText('告警规则', 'button');
  await sleepMs(300);
  t = await text();
  pass('P23 规则标签覆盖 13 条预置规则与字段（范围/指标/单位/窗口/条件/持续/恢复/等级/开关）',
    t.includes('输出产能利用率过高') && t.includes('连续 5 分钟 > 90%') && t.includes('连续 3 分钟 < 80%') && t.includes('节点失联') && t.includes('单卡故障') && t.includes('保障缺口') && t.includes('网关无可用目标') && t.includes('缺测'), t.slice(0, 160));
  const ruleCountBefore = await stateExpr('s.alertRules.length');
  await click('[data-testid="p23-new-rule"]');
  await sleepMs(250);
  await fill('[data-testid="p23-rule-name"]', '自定义输出负载规则');
  await fill('[data-testid="p23-rule-metric"]', '输出产能利用率');
  await fill('[data-testid="p23-rule-condition"]', '连续 5 分钟 > 90%');
  await fill('[data-testid="p23-rule-recover"]', '连续 3 分钟 < 80%');
  await click('[data-testid="p23-create-rule-submit"]');
  await sleepMs(350);
  const ruleCountAfter = await stateExpr('s.alertRules.length');
  pass('P23 新建自定义规则成功（管理员/操作员可写）', ruleCountAfter === ruleCountBefore + 1, `${ruleCountBefore}→${ruleCountAfter}`);
  await cdp.eval('window.__v4.setRole("viewer")');
  await sleepMs(250);
  const viewerAckBlocked = await stateExpr(`(() => { try { window.__v4.actions.ackAlert(s.alerts[0].id); return 'allowed'; } catch (e) { return e.message; } })()`);
  const viewerRuleBlocked = await stateExpr(`(() => { try { window.__v4.actions.toggleAlertRule('R-TEMP', false); return 'allowed'; } catch (e) { return e.message; } })()`);
  pass('查看者只读：告警领取与规则启停写入被拒绝', String(viewerAckBlocked).includes('无权限') && String(viewerRuleBlocked).includes('无权限'), `${viewerAckBlocked} | ${viewerRuleBlocked}`);
  const toggleDisabled = await cdp.eval('document.querySelector(\'[data-testid="p23-rule-toggle-R-TEMP"]\')?.disabled === true');
  pass('查看者界面禁用规则开关与写操作入口', toggleDisabled === true);
  await cdp.eval('window.__v4.setRole("operator")');
  await sleepMs(250);
  pass('操作员角色可执行告警/规则写操作权限', await stateExpr(`window.__v4.actions.toggleAlertRule('R-TEMP', false).enabled === false`));

  // 6. 06 主线：C02 扩产联验确认 → 09:00 → L02 故障告警 → 恢复复验关闭 → 18:00 到期
  await cdp.eval('window.__v4.setRole("operator"); window.__v4.switchScenario("ops"); window.__v4.resetScenario("ops")');
  await sleepMs(400);
  await cdp.eval(`(() => {
    window.__v4.actions.evaluateDemand('D-C02');
    window.__v4.actions.expandLine('L02');
    window.__v4.actions.validateLine('L02');
    window.__v4.actions.evaluateDemand('D-C02');
    window.__v4.actions.confirmDemand('D-C02');
    window.__v4.advanceClock('2026-12-29T09:00:00+08:00');
  })()`);
  await sleepMs(400);
  const preFault = await stateExpr(`({
    clock: s.clock,
    ledger: window.__v4.selectors.ledgerAt(s, 'PL01', s.clock),
    rate: window.__v4.selectors.costRateAt(s, s.clock),
    hourUnit: window.__v4.selectors.unitCostsForWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00'),
  })`);
  pass('主线：09:00 保障生效（有效 220k/44k，保障 200k/40k，剩余 20k/4k，缺口 0）',
    near(preFault.ledger.effective.in, 220000) && near(preFault.ledger.guaranteed.in, 200000) && near(preFault.ledger.remaining.in, 20000) && near(preFault.ledger.gap.in, 0), JSON.stringify({ e: preFault.ledger.effective, g: preFault.ledger.guaranteed, r: preFault.ledger.remaining }));
  pass('主线：09:00 小时成本 310 = 生产 310 + 闲置 0', near(preFault.rate.total, 310) && near(preFault.rate.production, 310) && near(preFault.rate.idle, 0), `${preFault.rate.production}/${preFault.rate.idle}/${preFault.rate.total}`);
  pass('主线：09:00 已实现 08:00–09:00 小时桶 1 亿 Token；扩产占用自 08:00 起使该窗成本为 310 → 综合 3.10',
    preFault.hourUnit.processedTokens === 100000000 && near(preFault.hourUnit.totalCost, 310) && near(preFault.hourUnit.totalUnitCost, 3.1), JSON.stringify(preFault.hourUnit));

  // 故障注入前查看 P21/P22/P27
  await nav('/monitoring/products');
  t = await text();
  pass('P21 正常态：有效 220,000/44,000、保障 200,000/40,000、缺口 0/0、R 待评估', t.includes('220,000 / 44,000') && t.includes('200,000 / 40,000') && t.includes('待评估') && t.includes('0 / 0'));
  await nav('/monitoring/gateway');
  t = await text();
  pass('P22 正常态：可接流目标 L01、L02，无目标缺测显示空值/原因', t.includes('可接流：L01、L02') && t.includes('快照时刻 09:00'));
  await nav('/analytics/cost');
  t = await text();
  pass('P27 09:00（已扩容确认）：小时成本速率 310 = 生产 310 + 闲置 0', t.includes('¥310.00') && t.includes('生产 ¥310.00') && t.includes('闲置 ¥0.00'), t.slice(0, 120));

  // 注入 L02 整线故障
  await cdp.eval('window.__v4.injectFault("L02")');
  await sleepMs(400);
  const faultState = await stateExpr(`({
    ledger: window.__v4.selectors.ledgerAt(s, 'PL01', s.clock),
    alert: s.alerts.find(a => a.ruleId === 'R-INST-ABN' && a.status === '待确认') || null,
    activeAlerts: window.__v4.selectors.activeAlerts(s).length,
    rate: window.__v4.selectors.costRateAt(s, s.clock),
  })`);
  pass('主线：L02 故障 → 有效 100k/20k，保障 200k/40k，缺口 100k/20k，剩余 0', near(faultState.ledger.effective.in, 100000) && near(faultState.ledger.guaranteed.in, 200000) && near(faultState.ledger.gap.in, 100000) && near(faultState.ledger.remaining.in, 0), JSON.stringify({ e: faultState.ledger.effective, g: faultState.ledger.guaranteed, gap: faultState.ledger.gap }));
  pass('主线：L02 故障产生待确认告警（R-INST-ABN 严重）', faultState.alert && faultState.alert.level === '严重' && faultState.activeAlerts === 1, JSON.stringify({ id: faultState.alert?.id, level: faultState.alert?.level }));
  pass('主线：故障时段五类成本仍合计 310（生产 160 + 故障 150）', near(faultState.rate.total, 310) && near(faultState.rate.production, 160) && near(faultState.rate.fault, 150), `${faultState.rate.production}/${faultState.rate.fault}/${faultState.rate.total}`);
  const evalResult = await cdp.eval('window.__v4.actions.evaluateAlerts()');
  await sleepMs(300);
  const evalState = await stateExpr(`({ gapAlert: s.alerts.find(a => a.ruleId === 'R-GUARANTEE-GAP' && a.objectId === 'PL01') || null })`);
  pass('规则评估：按当前指标生成保障缺口告警（缺测规则单独标记，不产生/不清理）', evalResult.evaluated >= 10 && evalResult.created >= 1 && evalResult.missing >= 1 && evalState.gapAlert && evalState.gapAlert.status === '待确认', JSON.stringify(evalResult));
  const evalAgain = await cdp.eval('window.__v4.actions.evaluateAlerts()');
  await sleepMs(250);
  const gapCountAfter = await stateExpr(`s.alerts.find(a => a.ruleId === 'R-GUARANTEE-GAP' && a.objectId === 'PL01')?.count || 0`);
  pass('规则评估幂等：持续事件已存在不重复新建告警', evalAgain.created === 0 && gapCountAfter === 1, JSON.stringify({ again: evalAgain, count: gapCountAfter }));

  await nav('/monitoring/products');
  t = await text();
  pass('P21 故障态：有效 100,000/20,000、保障 200,000/40,000、有效台账缺口 100,000/20,000 与实时风险缺口分列',
    t.includes('100,000 / 20,000') && t.includes('100,000 / 40,000') === false && t.includes('200,000 / 40,000') && t.includes('保障缺口') && t.includes('实时风险缺口') && t.includes('待评估') && t.includes('100,000 / 20,000'));
  const p21LedgerBtn = await cdp.eval('!!document.querySelector(\'[data-testid="p21-goto-ledger"]\')');
  pass('P21 可进入受影响保障时窗（P14 台账）', p21LedgerBtn);
  await nav('/monitoring/products?productLine=PL01&mrange=15m');
  await cdp.screenshot('qa/v4/monitoring-analytics/screenshots/P21-product-monitor-fault.png').catch(() => {});

  await nav('/monitoring/gateway');
  t = await text();
  pass('P22 故障态：轮询/可接流仅 L01（L02 被摘除）', t.includes('可接流：L01') && !t.includes('可接流：L01、L02'), t.slice(0, 200));

  await nav('/monitoring/alerts');
  t = await text();
  pass('P23 当前告警显示 L02 整线故障（严重 · 待确认 · 影响客户）', t.includes('生产线 L02 整线故障') && t.includes('待确认') && t.includes('严重'));
  const lineAlertId = faultState.alert?.id;
  await click(`[data-testid="p23-ack-${lineAlertId}"]`);
  await sleepMs(300);
  const ackState = await stateExpr(`(() => { const a = s.alerts.find(x => x.id === ${JSON.stringify(lineAlertId)}); return a ? { status: a.status, assignee: a.assignee, timeline: a.timeline.map(t => t.action) } : null; })()`);
  pass('P23 操作员领取告警：待确认 → 处理中，记录处置人', ackState && ackState.status === '处理中' && ackState.assignee === '李操作' && ackState.timeline.includes('领取'), JSON.stringify(ackState));
  // 恢复前禁止关闭
  const closeBeforeRecover = await stateExpr(`(() => { try { window.__v4.actions.closeAlert(${JSON.stringify(lineAlertId)}, '未恢复关闭'); return 'allowed'; } catch (e) { return e.message; } })()`);
  pass('P23 处理中（未恢复）不允许关闭隐藏异常', String(closeBeforeRecover).includes('尚未恢复'), closeBeforeRecover);
  // 恢复故障 → 自动恢复
  await cdp.eval('window.__v4.actions.recoverFault("L02")');
  await sleepMs(400);
  const recovered = await stateExpr(`(() => { const a = s.alerts.find(x => x.id === ${JSON.stringify(lineAlertId)}); const f = s.faults.find(x => x.targetType === 'line' && x.targetId === 'L02'); return { status: a?.status, recoveredAt: a?.recoveredAt, gap: window.__v4.selectors.ledgerAt(s, 'PL01', s.clock).gap, effective: window.__v4.selectors.ledgerAt(s, 'PL01', s.clock).effective, fault: f ? { status: f.status, startedAt: f.startedAt, recoveredAt: f.recoveredAt } : null }; })()`);
  pass('L02 恢复复验：有效产能恢复 220k/44k，台账缺口归零，告警自动恢复', near(recovered.effective.in, 220000) && near(recovered.gap.in, 0) && recovered.status === '已恢复' && recovered.fault?.status === 'recovered', JSON.stringify(recovered));
  await nav('/monitoring/products');
  t = await text();
  pass('P21 恢复后：保障缺口清除（0 / 0），R 仍待评估', t.includes('0 / 0') && t.includes('待评估') && !t.includes('200,000 / 40,000\n100,000 / 20,000'));
  await nav('/monitoring/alerts');
  await click(`[data-testid="p23-close-${lineAlertId}"]`);
  await sleepMs(250);
  await fill('[data-testid="p23-close-reason"]', 'L02 故障排除并完成复验，操作员记录原因后关闭');
  await click('[data-testid="p23-close-submit"]');
  await sleepMs(350);
  const lineClosed = await stateExpr(`(() => { const a = s.alerts.find(x => x.id === ${JSON.stringify(lineAlertId)}); const f = s.faults.find(x => x.targetType === 'line' && x.targetId === 'L02'); return { status: a?.status, resolution: a?.resolution, fault: f ? { startedAt: f.startedAt, recoveredAt: f.recoveredAt, status: f.status } : null }; })()`);
  pass('P23 恢复后操作员记录原因关闭；故障时段仍保留可查', lineClosed.status === '已关闭' && String(lineClosed.resolution).includes('记录原因') && lineClosed.fault?.status === 'recovered', JSON.stringify(lineClosed));
  await nav('/monitoring/compute');
  t = await text();
  pass('P18 故障/恢复时间线保留 L02 故障时段并可保留时段', t.includes('故障 / 恢复时间线') && t.includes('L02') && t.includes('保留时段'));
  await cdp.screenshot('qa/v4/monitoring-analytics/screenshots/P18-compute-monitor.png').catch(() => {});
  await nav('/monitoring/alerts');
  await cdp.screenshot('qa/v4/monitoring-analytics/screenshots/P23-alert-center.png').catch(() => {});

  // 7. P27 独立成本对照 + 零处理量 + 资源/生产口径互查
  await cdp.eval('window.__v4.switchScenario("ops"); window.__v4.resetScenario("ops"); window.__v4.setRole("admin"); window.__v4.advanceClock("2026-12-29T09:00:00+08:00")');
  await sleepMs(400);
  await nav('/analytics/cost');
  t = await text();
  pass('P27 独立成本对照（08:00–09:00）：1 亿 Token → 2.60 / 3.10 元/百万 Token', t.includes('¥2.60 / ¥3.10') && t.includes('100,000,000') && t.includes('¥260.00') && t.includes('¥310.00'), t.match(/独立成本对照[^\n]*/)?.[0] || '');
  const costChecks = await stateExpr(`(() => {
    const ca = window.__v4.selectors.costAnalytics(s, 'custom', { startIso: '2026-12-29T08:00:00+08:00', endIso: '2026-12-29T09:00:00+08:00' });
    const zero = window.__v4.selectors.analyticsCostSummary(s, '2026-12-29T10:00:00+08:00', '2026-12-29T11:00:00+08:00', false);
    const resTotal = ca.resourceRows.reduce((a, r) => a + r.amount, 0);
    const prodSum = ca.productionRows.filter(r => r.kind === 'productLine').reduce((a, r) => a + r.productionCost, 0);
    const nonProd = ca.productionRows.reduce((a, r) => a + r.otherCost, 0);
    const cats = ['maintenance','fault','qa','production','idle','unverified'].map(k => ca.summary[k + 'Cost']);
    return {
      total: ca.summary.totalCost, production: ca.summary.productionCost, idle: ca.summary.idleCost, fault: ca.summary.faultCost,
      resTotal, prodSum, nonProd, conservationOk: ca.summary.conservationOk,
      catsSum: cats.reduce((a,b)=>a+b,0), processed: ca.summary.processedTokens, unitProd: ca.summary.productionUnitCost, unitTotal: ca.summary.totalUnitCost,
      zeroFees: [zero.productionCost, zero.totalCost, zero.processedTokens, zero.productionUnitCost, zero.totalUnitCost],
      categoryOrder: ca.categoryOrder,
    };
  })()`);
  pass('P27 五类成本守恒：已归集 + 待核对 = 已知租金（生产 260 + 闲置 50 = 310）', costChecks.conservationOk && near(costChecks.total, 310) && near(costChecks.production, 260) && near(costChecks.idle, 50) && near(costChecks.catsSum, 310), JSON.stringify(costChecks));
  pass('P27 资源视角与生产视角引用同一明细（合计相等，生产 260 + 非生产 50 = 310）', near(costChecks.resTotal, costChecks.total) && near(costChecks.prodSum, 260) && near(costChecks.nonProd, 50) && near(costChecks.prodSum + costChecks.nonProd, costChecks.total), JSON.stringify({ res: costChecks.resTotal, prod: costChecks.prodSum, non: costChecks.nonProd }));
  const p27SummaryText = await cdp.eval('document.querySelector(\'[data-testid="p27-production-summary"]\')?.innerText || ""');
  pass('P27 生产视角汇总行标明产品线汇总层与生产线明细不重复求和', p27SummaryText.includes('汇总') && p27SummaryText.includes('¥') && p27SummaryText.includes('不重复求和'), p27SummaryText.slice(0, 100));
  pass('P27 零处理量：费用保留 260/310，单位成本为空', near(costChecks.zeroFees[0], 260) && near(costChecks.zeroFees[1], 310) && costChecks.zeroFees[2] === 0 && costChecks.zeroFees[3] === null && costChecks.zeroFees[4] === null, JSON.stringify(costChecks.zeroFees));
  pass('P27 分类顺序 维护>故障>评测>生产>闲置（五类顺序裁定）', JSON.stringify(costChecks.categoryOrder) === JSON.stringify(['maintenance', 'fault', 'qa', 'production', 'idle']));
  // 导出 CSV（查看者只读也可导出当前结果）
  await cdp.eval('window.__v4.setRole("viewer")');
  await sleepMs(250);
  await nav('/analytics/cost');
  const csvClicked = await click('[data-testid="p27-export-resource-csv"]');
  await sleepMs(300);
  const exportNote = await cdp.eval('document.querySelector(\'[data-testid="p27-export-resource-note"]\')?.innerText || ""');
  pass('分析页按权限导出当前结果（CSV 含筛选/单位/时间/覆盖率提示）', csvClicked && exportNote.includes('已导出') && exportNote.includes('筛选、单位、时间、覆盖率'), exportNote);
  await cdp.eval('window.__v4.setRole("admin")');
  await sleepMs(200);
  await nav('/analytics/cost');
  await cdp.screenshot('qa/v4/monitoring-analytics/screenshots/P27-cost-analytics.png').catch(() => {});

  // 8. P24 生产分析 & P25 效率分析 & P26 质量分析 & P28 客户分析 关键数值
  await nav('/analytics/production');
  t = await text();
  const p24 = await stateExpr(`(() => { const r = window.__v4.selectors.productionAnalytics(s, 'day'); return { processed: r.factoryRow.processed, hitRate: r.factoryRow.hitRate, effective: r.factoryRow.effectiveNow, buckets: r.buckets.length, pl: r.byProductLine[0], supply: r.supplyDemand[0] }; })()`);
  pass('P24 生产分析：今日处理量、命中率、标准/有效产能与供需缺口口径', t.includes('生产分析') && t.includes('命中率') && t.includes('耗时扩容按时间加权') && t.includes('同桶聚合') && p24.processed >= 0 && p24.effective.in === 180000, JSON.stringify({ processed: p24.processed, eff: p24.effective, bucketCount: p24.buckets }));
  pass('P24 供需：PL01 有效 180k/36k，已保障 80k/16k，剩余 100k/20k', p24.supply && p24.supply.effective.in === 180000 && p24.supply.guaranteed.in === 80000 && p24.supply.remaining.in === 100000, JSON.stringify(p24.supply && { e: p24.supply.effective, g: p24.supply.guaranteed, r: p24.supply.remaining }));

  await nav('/analytics/efficiency');
  t = await text();
  const p25 = await stateExpr(`(() => { const r = window.__v4.selectors.efficiencyAnalytics(s, 'day'); return { dep: r.factoryRow.deploymentRate, cards: [r.factoryRow.occupiedCards, r.factoryRow.totalCards], compute: r.factoryRow.computeUtil, roles: r.byLine.map(l => ({ code: l.code, roles: l.roleBreakdown.map(x => x.role), gain: l.actualThroughputIn })) }; })()`);
  pass('P25 效率分析：部署率 80%（32/40 卡）、计算利用率有样本、按机型/配方比较与 P/D 分离列示说明', near(p25.dep, 0.8) && p25.cards[0] === 32 && p25.cards[1] === 40 && p25.compute != null && t.includes('按机型比较') && t.includes('P/D 分离') && t.includes('联合产能'), JSON.stringify({ dep: p25.dep, cards: p25.cards, compute: p25.compute }));

  await nav('/analytics/quality');
  t = await text();
  pass('P26 质量分析：QA 评测结论、TTFT/TPOT、成功率分母与空值规则可见', t.includes('投产前模型效果评测') && t.includes('TTFT') && t.includes('TPOT') && t.includes('少于 2 个输出或时间戳缺失为空') && t.includes('鉴权拒绝不进入分母') && t.includes('QA-01'));
  await click('[data-testid="analytics-range-week"]');
  await sleepMs(400);
  const p26 = await stateExpr(`(() => { const r = window.__v4.selectors.qualityAnalytics(s, 'week'); return { reqs: r.overall.requests, ttft: r.overall.ttft, tpot: r.overall.tpot, success: r.overall.success.successRate, qaCount: r.qaRecords.length }; })()`);
  pass('P26 质量分析（周窗口）：逐请求样本计算 TTFT/TPOT 分位数与成功率', p26.reqs >= 13 && p26.ttft.mean != null && p26.ttft.p95 != null && p26.tpot.mean != null && p26.qaCount === 3, JSON.stringify({ reqs: p26.reqs, ttft: p26.ttft.mean, tpot: p26.tpot.mean, success: p26.success }));

  await nav('/analytics/customers');
  t = await text();
  pass('P28 客户分析：需求峰值/保障额/使用率/处理量/质量/风险时长与网关无优先调度提示', t.includes('需求峰值') && t.includes('已确认预留') && t.includes('保障使用率') && t.includes('超额流量') && t.includes('已预留，网关未启用客户优先调度') && t.includes('星河云科技') && t.includes('80,000 / 16,000'));
  const p28 = await stateExpr(`(() => { const r = window.__v4.selectors.customerAnalytics(s, 'custom', { startIso: '2026-12-29T08:00:00+08:00', endIso: '2026-12-29T09:00:00+08:00' }); const c01 = r.rows.find(x => x.customerId === 'C01'); return c01 ? { guaranteed: c01.guaranteedNow, processed: c01.processed, usageIn: c01.usageRateIn, usageOut: c01.usageRateOut, excess: c01.excessTokens, risk: c01.riskDurationSec, quality: c01.quality } : null; })()`);
  pass('P28 独立小时对照：C01 保障 80k/16k、处理量 1 亿、保障使用率 20.8% / 69.4%、超额 0',
    p28 && p28.guaranteed.in === 80000 && p28.processed === 100000000 && near(p28.usageIn, 16667 / 80000, 1e-4) && near(p28.usageOut, 11111 / 16000, 1e-2) && p28.excess === 0 && p28.risk === 0, JSON.stringify(p28));
  await cdp.screenshot('qa/v4/monitoring-analytics/screenshots/P28-customer-analytics.png').catch(() => {});

  // 9. P28 风险并集（主线故障时）与受影响客户
  await cdp.eval(`(() => {
    window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops');
    window.__v4.actions.evaluateDemand('D-C02'); window.__v4.actions.expandLine('L02'); window.__v4.actions.validateLine('L02');
    window.__v4.actions.evaluateDemand('D-C02'); window.__v4.actions.confirmDemand('D-C02');
    window.__v4.advanceClock('2026-12-29T09:00:00+08:00'); window.__v4.injectFault('L02');
  })()`);
  await sleepMs(350);
  const riskState = await stateExpr(`(() => { const r = window.__v4.selectors.customerAnalytics(s, 'day'); return { merged: r.riskUnion.merged, affected: r.affectedCustomers, customers: r.rows.filter(c => c.riskDurationSec > 0).map(c => c.code) }; })()`);
  pass('P28 故障期：多个风险事件交叠取并集，受影响客户列表含 C01/C02 且不等同违约结论', riskState.merged.length >= 1 && riskState.affected.length >= 2 && riskState.affected.some((a) => a.customerId === 'C01') && riskState.affected.some((a) => a.customerId === 'C02'), JSON.stringify(riskState.affected));
  await cdp.eval('window.__v4.recoverFault("L02")');
  await sleepMs(300);
  const riskCleared = await stateExpr(`window.__v4.selectors.customerRiskUnion(s, '2026-12-29T00:00:00+08:00', s.clock).merged.length`);
  pass('P28 恢复复验后风险时窗清除', riskCleared === 0, `merged=${riskCleared}`);

  // 10. 18:00 到期与 AS03 仍计租
  await cdp.eval(`(() => {
    window.__v4.resetScenario('ops');
    window.__v4.actions.evaluateDemand('D-C02'); window.__v4.actions.expandLine('L02'); window.__v4.actions.validateLine('L02');
    window.__v4.actions.evaluateDemand('D-C02'); window.__v4.actions.confirmDemand('D-C02');
    window.__v4.advanceClock('2026-12-29T18:00:00+08:00');
  })()`);
  await sleepMs(350);
  const t18 = await stateExpr(`(() => { const l = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); const r = window.__v4.selectors.costRateAt(s, s.clock); return { remaining: l.remaining, guaranteed: l.guaranteed, effective: l.effective, total: r.total, production: r.production, idle: r.idle, as03: s.nodes.find(n => n.id === 'AS03')?.usage }; })()`);
  pass('主线推进 18:00：C02 到期，保障 80k/16k，剩余 140k/28k，AS03 仍占用计租（生产 310）', t18.guaranteed.in === 80000 && t18.remaining.in === 140000 && t18.as03 === '已占用' && near(t18.production, 310) && near(t18.idle, 0), JSON.stringify(t18));

  // 10b. 相同规则+对象持续事件合并并累计次数（复检恢复未关闭后再次故障）
  await cdp.eval(`(() => { window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops'); window.__v4.setRole('operator'); window.__v4.actions.injectCardFault('CARD-AS02-1', '首次故障'); window.__v4.actions.recheckCard('CARD-AS02-1', '复检通过'); window.__v4.actions.injectCardFault('CARD-AS02-1', '再次故障'); })()`);
  await sleepMs(300);
  const mergeState = await stateExpr(`(() => { const list = s.alerts.filter(a => a.ruleId === 'R-CARD-FAULT' && a.objectId === 'CARD-AS02-1'); const a = list[0]; return { count: list.length, id: a?.id, times: a?.count, status: a?.status, timeline: a?.timeline.map(t => t.action) || [] }; })()`);
  pass('相同规则+对象持续/再次事件合并为同一告警并累计次数', mergeState.count === 1 && mergeState.times === 2 && mergeState.status === '待确认' && mergeState.timeline.includes('再次触发'), JSON.stringify(mergeState));

  // 11. fresh 空态：P18–P28 均不报错
  await cdp.eval('window.__v4.switchScenario("fresh"); window.__v4.resetScenario("fresh"); window.__v4.setRole("admin")');
  await sleepMs(350);
  let freshReach = 0;
  const freshProblems = [];
  for (const [path, id] of pages) {
    await nav(path);
    const info = await cdp.eval(`(() => ({ has: !!document.querySelector('[data-testid="page-${id}"]'), err: !!document.querySelector('[data-testid="page-error"]'), text: (document.querySelector('[data-testid="page-${id}"]')?.innerText || '').length }))()`);
    if (info.has && !info.err && info.text > 40) freshReach += 1;
    else freshProblems.push(`${id}:${JSON.stringify(info)}`);
  }
  pass('fresh 空厂场景：P18–P28 均为可读空态/提示，无渲染异常', freshReach === 11, `fresh=${freshReach}/11 ${freshProblems.join(' | ')}`);
  await cdp.eval('window.__v4.switchScenario("ops")');
  await sleepMs(250);

  // 12. 网络与错误检查
  const apiReqs = cdp.network.filter((n) => n.url.includes('/api/'));
  const errLogs = cdp.logs.filter((l) => /error/i.test(l));
  pass('无 /api 后端请求（隔离 Mock）', apiReqs.length === 0, JSON.stringify(apiReqs.slice(0, 3)));
  const consoleErrors = cdp.console.filter((c) => c.type === 'error');
  pass('无页面 console error / 运行时异常', consoleErrors.length === 0 && errLogs.length === 0, JSON.stringify([...consoleErrors, ...errLogs].slice(0, 3)));

} catch (e) {
  console.error('QA SCRIPT ERROR:', e);
  pass('QA 脚本执行未中断', false, e instanceof Error ? e.message : String(e));
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { browser.proc.kill('SIGKILL'); } catch {}
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n=== SUMMARY: ${passed}/${results.length} passed ===`);
if (results.some((r) => !r.ok)) {
  console.log('FAILED:');
  for (const r of results.filter((x) => !x.ok)) console.log(` - ${r.name} :: ${r.detail}`);
}
process.exit(results.every((r) => r.ok) ? 0 : 1);