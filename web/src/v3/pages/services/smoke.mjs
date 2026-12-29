// V3 Track B (services) smoke: P12/P14 direct-call, dept subject, appowner scope.
import { launch, newTab, sleep, BASE } from '../../../../tests/browser/cdp.mjs';

const results = [];
function pass(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + detail : ''}`);
}
async function selectVal(cdp, sel, value) {
  return cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) throw new Error('no select: ' + ${JSON.stringify(sel)});
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  })()`);
}
async function has(cdp, sel) { return cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`); }
async function waitFor(cdp, fn, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await cdp.eval(fn)) return true;
    await sleep(100);
  }
  return false;
}
const stateExpr = `(() => { const s = window.__v3.getState(); return JSON.parse(JSON.stringify({ reqs: s.requests, services: s.services, clock: s.clock })); })()`;

const browser = launch({ port: 9345 });
let cdp;
try {
  await sleep(900);
  cdp = await newTab(9345);
  await cdp.navigate(BASE + '/services/bindings');
  await sleep(500);
  await cdp.eval(`window.__v3.resetScenario(); window.__v3.setIdentity('operator');`);
  await sleep(500);

  let text = await cdp.text();
  pass('P12 页面渲染', await has(cdp, '[data-testid="page-P12"]'));
  pass('P12 无 应用/授权应用 文案', !text.includes('应用'), text.includes('应用') ? text.slice(Math.max(0, text.indexOf('应用') - 20), text.indexOf('应用') + 20) : '');
  pass('P12 列表含 S01/S02', text.includes('qwen3-32b') && text.includes('deepseek-v3') && await has(cdp, '[data-testid="service-row-S01"]'));

  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(400);
  pass('P12 详情抽屉打开', await has(cdp, '[data-testid="service-detail-drawer"]'));
  pass('P12 Tab 测试 id 存在且无授权应用', await has(cdp, '[data-testid="tab-lines"]') && await has(cdp, '[data-testid="tab-policy"]') && await has(cdp, '[data-testid="tab-guarantees"]') && await has(cdp, '[data-testid="tab-trial"]'));
  text = await cdp.text();
  pass('P12 详情无 应用 文案', !text.includes('应用'));
  pass('P12 详情含接入地址/调用标识/镜像推理框架', text.includes('mock://gateway/v1/qwen3-32b') && text.includes('qwen3-32b') && /IV-01|vLLM/.test(text), (text.match(/推理镜像 \/ 推理框架[\s\S]{0,80}/) || [''])[0].replace(/\n/g, ' '));
  pass('P12 保障与借用 Tab 标签正确且非授权应用', await cdp.eval(`(() => { const t=document.querySelector('[data-testid="tab-guarantees"]'); return t ? t.textContent : ''; })()`).then(x => x.includes('保障与借用') && !x.includes('授权应用')));

  // 保障与借用 tab
  await cdp.click('[data-testid="tab-guarantees"]');
  await sleep(300);
  text = await cdp.text();
  pass('P12 保障与借用 部门主体（客服部/产品部/办公室）', text.includes('客服部') && text.includes('产品部') && text.includes('办公室') && text.includes('保障与借用'));
  pass('P12 保障与借用 客服部可借上限 30,000/6,000 + 产品部禁借', text.includes('30,000') && text.includes('6,000') && (text.includes('禁止借用') || text.includes('原部门未开启借用许可')));
  pass('P12 保障与借用 借用记录借出部门', text.includes('借用记录') && text.includes('BR-01') === false && await has(cdp, '[data-testid="borrow-row-BR-01"]'));
  pass('P12 保障与借用 跳转产能台账入口', await has(cdp, '[data-testid="btn-open-ledger"]'));

  // 策略 tab + 演练（无 appId）
  await cdp.click('[data-testid="tab-policy"]');
  await sleep(300);
  text = await cdp.text();
  pass('P12 策略预览 55.56%/44.44%', text.includes('55.56%') && text.includes('44.44%'));
  pass('P12 演练无应用选择', !(await has(cdp, '[data-testid="drill-app-select"]')));
  await cdp.fill('[data-testid="drill-count"]', '9');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="drill-summary"]')`, 6000);
  text = await cdp.text();
  pass('P12 演练按产能 9 次 = 5:4', text.includes('L01 5 次') && text.includes('L02 4 次'), (text.match(/模拟发送 9 次：[^\n]+/) || [''])[0]);
  let st = await cdp.eval(stateExpr);
  const drillReqs = st.reqs.filter((r) => !r.isSample && r.requestNo.startsWith('DRILL-'));
  pass('P12 演练请求为直连（无 appId）', drillReqs.length === 9 && drillReqs.every((r) => !r.appId), `n=${drillReqs.length} appIds=${[...new Set(drillReqs.map(r => r.appId))].join(',')}`);

  // round robin 4 = 2:2
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'round_robin');
  await sleep(150);
  await cdp.click('[data-testid="btn-policy-save"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="policy-ok"]')`, 3000);
  await cdp.fill('[data-testid="drill-count"]', '4');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(700);
  text = await cdp.text();
  pass('P12 演练轮询 4 次 = 2:2', text.includes('L01 2 次') && text.includes('L02 2 次'));

  // weighted 3:1
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'weighted');
  await sleep(150);
  await cdp.fill('[data-testid="weight-input-L01"]', '3');
  await cdp.fill('[data-testid="weight-input-L02"]', '1');
  await sleep(150);
  text = await cdp.text();
  pass('P12 加权归一比例 3:1', text.includes('L01 3 : L02 1'));
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await cdp.fill('[data-testid="drill-count"]', '4');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(700);
  text = await cdp.text();
  pass('P12 演练加权 3:1', text.includes('L01 3 次') && text.includes('L02 1 次'));

  // pinned L02 + fault
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'pinned');
  await sleep(150);
  await selectVal(cdp, '[data-testid="policy-pinned-line-select"]', 'L02');
  await sleep(150);
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:true})`);
  await sleep(300);
  text = await cdp.text();
  pass('P12 指定产线离线预览警告', text.includes('指定产线 L02 当前不可用'));
  await cdp.fill('[data-testid="drill-count"]', '2');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(700);
  text = await cdp.text();
  pass('P12 指定产线离线明确失败', text.includes('PINNED_LINE_UNAVAILABLE') || text.includes('2 次被拒绝'));
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:false})`);
  await sleep(200);

  // restore capacity policy
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'capacity');
  await sleep(150);
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);

  // trial direct
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  pass('P12 在线体验无应用/凭据选择', !(await has(cdp, '[data-testid="trial-app-select"]')) && !(await has(cdp, '[data-testid="trial-key-select"]')) && await has(cdp, '[data-testid="trial-service-select"]') && await has(cdp, '[data-testid="trial-prompt"]'));
  await selectVal(cdp, '[data-testid="trial-dept-select"]', '客服部');
  await cdp.fill('[data-testid="trial-prompt"]', '冒烟直连提示词：请介绍 V3 演示。');
  const before = await cdp.eval(stateExpr);
  const beforeCount = before.reqs.filter((r) => !r.isSample).length;
  const usageTodayExpr = `(() => { const s = window.__v3.getState(); const u = window.__v3.selectors.computeUsageForRange(s, '2027-01-02T00:00:00+08:00', '2027-01-02T08:00:01+08:00', { serviceIds: ['S01'], depts: ['客服部'] }); return u.total; })()`;
  const usageBefore = await cdp.eval(usageTodayExpr);
  await cdp.click('[data-testid="btn-send-trial"]');
  await sleep(120);
  const lockedDuringSend = await cdp.eval(`(() => { const b=document.querySelector('[data-testid="btn-send-trial"]'); return !!b && b.disabled; })()`);
  pass('P12 发送中按钮锁定', lockedDuringSend);
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 6000);
  const usageAfter = await cdp.eval(usageTodayExpr);
  pass('P12 直连体验 P16 今日用量 +1,200 Token（客服部/S01）', usageAfter - usageBefore === 1200, `before=${usageBefore} after=${usageAfter} delta=${usageAfter - usageBefore}`);
  text = await cdp.text();
  const reqNoMatch = text.match(/REQ-UI-[A-Z0-9-]+/);
  const trialReqNo = reqNoMatch ? reqNoMatch[0] : '';
  pass('P12 在线体验结果 实际产线 S01 L01/L02', /实际产线[\s\S]{0,40}L0[12]/.test(text), (text.match(/L0[12][^\n]{0,30}/) || [''])[0]);
  pass('P12 在线体验结果 1,200 Token / 70% / 追踪号', text.includes('1,200 Token') && text.includes('70%') && /TRC-/.test(text));
  pass('P12 在线体验结果 部门=客服部', text.includes('客服部'));
  const after = await cdp.eval(stateExpr);
  const realAfter = after.reqs.filter((r) => !r.isSample);
  const created = realAfter[realAfter.length - 1];
  pass('P12 直连请求写入 state（无 appId、1000/700/200、1,200）',
    realAfter.length === beforeCount + 1 && !created.appId && created.dept === '客服部' && created.inputTokens === 1000 && created.hitTokens === 700 && created.outputTokens === 200 && !!created.traceId && !!created.lineId,
    `len=${realAfter.length} appId=${JSON.stringify(created.appId)} dept=${created.dept} line=${created.lineId}`);

  // replay dedup
  await cdp.click('[data-testid="btn-replay-request"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-replay-note"]')`, 4000);
  text = await cdp.text();
  const afterReplay = await cdp.eval(stateExpr);
  pass('P12 重放同请求号去重不重复计量',
    text.includes('已去重') && text.includes('不重复计量') && afterReplay.reqs.filter((r) => !r.isSample).length === realAfter.length,
    (text.match(/同请求号[^\n]+已去重[^\n]*/) || [''])[0]);

  // trial -> P14 link
  await cdp.click('[data-testid="btn-trial-view-request"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  pass('P12 → P14 跳转打开请求详情', await has(cdp, '[data-testid="page-P14"]') && await has(cdp, '[data-testid="request-detail-drawer"]'));
  text = await cdp.text();
  pass('P14 详情展示服务/部门/产线/追踪号/1,200', text.includes('客服部') && text.includes('S01') && /L0[12]/.test(text) && /TRC-/.test(text) && text.includes('1,200'));
  pass('P14 详情隐藏凭据/原文（无 Key/应用/提示词正文）',
    !text.includes('API Key') && !text.includes('完整 Key') && !text.includes('应用') && !text.includes('冒烟直连提示词：请介绍 V3 演示。'));
  pass('P14 详情复制追踪号/跳转按钮', await has(cdp, '[data-testid="btn-copy-trace"]') && await has(cdp, '[data-testid="btn-open-service"]') && await has(cdp, '[data-testid="btn-open-usage"]'));
  await cdp.click('[data-testid="request-detail-drawer"] button[aria-label="关闭"]');
  await sleep(300);

  // P14 list
  await cdp.navigate(BASE + '/services/requests');
  await sleep(500);
  text = await cdp.text();
  pass('P14 页面渲染', await has(cdp, '[data-testid="page-P14"]'));
  pass('P14 无应用筛选/列/文案', !text.includes('应用') && !(await has(cdp, '[data-testid="request-app-filter"]')));
  pass('P14 新筛选 testid 存在', await has(cdp, '[data-testid="request-filter-service"]') && await has(cdp, '[data-testid="request-filter-dept"]'));

  // filter by service+dept find new request
  await selectVal(cdp, '[data-testid="request-filter-service"]', 'S01');
  await selectVal(cdp, '[data-testid="request-filter-dept"]', '客服部');
  await sleep(300);
  const filteredText = await cdp.text();
  pass('P14 新直连请求按服务/部门可查', filteredText.includes('客服部') && filteredText.includes('S01'));
  const rows = await cdp.eval(`(() => [...document.querySelectorAll('[data-testid="request-row"]')].map(el => ({ dept: el.dataset.dept, svc: el.dataset.service, text: el.innerText })))()`);
  pass('P14 筛选结果均为客服部/S01 且含新请求', rows.length > 0 && rows.every((r) => r.dept === '客服部' && r.svc === 'S01'), `rows=${rows.length}`);
  const foundNew = rows.some((r) => r.text.includes(trialReqNo)) || filteredText.includes(trialReqNo);
  pass('P14 新直连请求可见（按请求号）', foundNew, `reqNo=${trialReqNo}`);
  await cdp.eval(`window.__v3.setIdentity('operator')`);
  await sleep(150);
  await cdp.navigate(BASE + '/services/requests');
  await sleep(500);
  await cdp.fill('[data-testid="request-search"]', trialReqNo);
  await sleep(300);
  const oneCount = await cdp.eval(`document.querySelectorAll('[data-testid="request-row"]').length`);
  pass('P14 同请求号只统计一条记录', oneCount === 1, `rows=${oneCount} reqNo=${trialReqNo}`);
  await cdp.fill('[data-testid="request-search"]', '');
  await selectVal(cdp, '[data-testid="request-status-filter"]', 'sample');
  await sleep(300);
  const sampleRows = await cdp.eval(`(() => [...document.querySelectorAll('[data-testid="request-row"]')].map(el => ({ dept: el.dataset.dept, svc: el.dataset.service, text: el.innerText })))()`);
  text = await cdp.text();
  pass('P14 昨日 4 条汇总样本按部门+服务标注已计入汇总',
    sampleRows.length === 4 && sampleRows.every((r) => r.text.includes('已计入汇总') && r.dept && !r.text.includes('应用')) && sampleRows.some((r) => /25 亿|2,500,000,000/.test(r.text)),
    sampleRows.map((r) => `${r.dept}/${r.svc}`).join(','));
  pass('P14 汇总样本身份为部门（客服部/产品部/办公室）', ['客服部', '产品部', '办公室'].every((d) => sampleRows.some((r) => r.dept === d)));

  // rejected record reason visible (from pinned drill)
  await selectVal(cdp, '[data-testid="request-status-filter"]', 'rejected');
  await sleep(300);
  text = await cdp.text();
  pass('P14 拒绝事件无用量原因可见', text.includes('PINNED_LINE_UNAVAILABLE') && (text.includes('不可用') || text.includes('被拒绝')), (text.match(/PINNED_LINE_UNAVAILABLE[^\n]*/) || [''])[0]);
  pass('P14 无应用列（表头）', !text.includes('应用') && await cdp.eval(`(() => [...document.querySelectorAll('.svc-request-table th')].map(t=>t.innerText).join('|'))()`).then((h) => !h.includes('应用')));

  // deep links
  await cdp.navigate(BASE + '/services/requests?request=' + encodeURIComponent(trialReqNo));
  await sleep(500);
  pass('P14 ?request= 深链定位详情', await has(cdp, '[data-testid="request-detail-drawer"]'));
  await cdp.click('[data-testid="request-detail-drawer"] button[aria-label="关闭"]');
  await sleep(200);
  const createdId = created.id;
  await cdp.navigate(BASE + '/services/requests?id=' + encodeURIComponent(createdId));
  await sleep(500);
  pass('P14 ?id= 深链定位详情', await has(cdp, '[data-testid="request-detail-drawer"]'));
  await cdp.navigate(BASE + '/services/requests?request=NOPE-404');
  await sleep(500);
  const missingText = await cdp.text();
  pass('P14 丢失请求号回列表并提示', !(await has(cdp, '[data-testid="request-detail-drawer"]')) && missingText.includes('未找到请求'));
  await cdp.navigate(BASE + '/services/requests?app=A01');
  await sleep(600);
  const appLegacyUrl = await cdp.eval('location.href');
  const legacyDept = await cdp.eval(`document.querySelector('[data-testid="request-filter-dept"]')?.value || ''`);
  text = await cdp.text();
  const bodyNoToast = await cdp.eval(`(() => { const b=document.querySelector('[data-testid="page-P14"]'); return b ? b.innerText : ''; })()`);
  pass('P14 旧 ?app=A01 转 ?dept=客服部 且列表无应用文案', appLegacyUrl.includes('dept=') && !appLegacyUrl.includes('app=') && legacyDept === '客服部' && !bodyNoToast.includes('应用'), appLegacyUrl + ' dept=' + legacyDept);

  // appowner
  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(200);
  await cdp.navigate(BASE + '/services/bindings');
  await sleep(600);
  text = await cdp.text();
  pass('P12 部门负责人仅见授权服务 S01（无 S02）', text.includes('qwen3-32b') && !text.includes('deepseek-v3'));
  pass('P12 部门负责人无 应用 文案与新建按钮', !text.includes('应用') && !(await has(cdp, '[data-testid="btn-new-service"]')) && text.includes('部门负责人'));
  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(300);
  await cdp.click('[data-testid="tab-policy"]');
  await sleep(300);
  pass('P12 部门负责人策略只读（无保存按钮，选择禁用）',
    !(await has(cdp, '[data-testid="btn-policy-save"]')) && await cdp.eval(`document.querySelector('[data-testid="policy-type-select"]').disabled`));
  pass('P12 部门负责人不可见演练', !(await has(cdp, '[data-testid="btn-policy-drill"]')));
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  pass('P12 部门负责人可在线体验授权服务（无应用选择）', await has(cdp, '[data-testid="trial-prompt"]') && await has(cdp, '[data-testid="btn-send-trial"]') && !(await has(cdp, '[data-testid="trial-app-select"]')));
  const stBeforeOwner = await cdp.eval(stateExpr);
  await cdp.fill('[data-testid="trial-prompt"]', '部门负责人直连体验测试');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 6000);
  text = await cdp.text();
  const stAfterOwner = await cdp.eval(stateExpr);
  const ownerReq = stAfterOwner.reqs.filter((r) => !r.isSample).slice(-1)[0];
  pass('P12 部门负责人体验写入客服部请求', stAfterOwner.reqs.filter((r) => !r.isSample).length === stBeforeOwner.reqs.filter((r) => !r.isSample).length + 1 && ownerReq.dept === '客服部' && !ownerReq.appId, `dept=${ownerReq.dept} line=${ownerReq.lineId}`);

  // appowner P14 scope
  await cdp.navigate(BASE + '/services/requests');
  await sleep(600);
  text = await cdp.text();
  const ownerRows = await cdp.eval(`(() => [...document.querySelectorAll('[data-testid="request-row"]')].map(el => ({ dept: el.dataset.dept, text: el.innerText })))()`);
  const ownerDeptValues = await cdp.eval(`(() => [...document.querySelector('[data-testid="request-filter-dept"]').options].map(o => o.value).filter(Boolean))()`);
  pass('P14 部门负责人仅见客服部记录', ownerRows.length > 0 && ownerRows.every((r) => r.dept === '客服部') && ownerDeptValues.length === 1 && ownerDeptValues[0] === '客服部', `rows=${ownerRows.length} depts=${ownerDeptValues.join(',')}`);
  pass('P14 部门负责人无应用文案', !text.includes('应用'));
  // URL other dept does not leak
  await cdp.navigate(BASE + '/services/requests?dept=' + encodeURIComponent('产品部'));
  await sleep(600);
  const ownerRows2 = await cdp.eval(`(() => [...document.querySelectorAll('[data-testid="request-row"]')].map(el => el.dataset.dept))()`);
  const text2 = await cdp.text();
  pass('P14 部门负责人 URL 传其他部门不泄露', ownerRows2.length > 0 && ownerRows2.every((d) => d === '客服部') && !text2.includes('产品部'), `depts=${[...new Set(ownerRows2)].join(',')}`);
  // deep link to product sample request (SA02S01) blocked
  await cdp.navigate(BASE + '/services/requests?id=SA02S01');
  await sleep(700);
  const blockedText = await cdp.text();
  const blockedRows = await cdp.eval(`(() => [...document.querySelectorAll('[data-testid="request-row"]')].map(el => el.dataset.dept))()`);
  pass('P14 部门负责人深链他人请求不打开且不泄露', !(await has(cdp, '[data-testid="request-detail-drawer"]')) && blockedRows.every((d) => d === '客服部') && !blockedText.includes('产品部'));

  // appowner unauthorized service deep link
  await cdp.navigate(BASE + '/services/bindings?id=S02');
  await sleep(700);
  const svcBlockedText = await cdp.text();
  pass('P12 部门负责人深链未授权服务不泄露', !(await has(cdp, '[data-testid="service-detail-drawer"]')) && !svcBlockedText.includes('deepseek-v3'));

  // console/network
  const errors = cdp.console.filter((c) => c.type === 'error');
  const logs = cdp.logs.filter((l) => /error/i.test(l));
  const apiRes = await cdp.eval(`performance.getEntriesByType('resource').map(e => e.name).filter(u => /\\/(api|v1)\\/|\\/v1\\b|\\/api\\b/.test(u))`);
  pass('无 console error', errors.length === 0 && logs.length === 0, JSON.stringify(errors.slice(0, 2)) + JSON.stringify(logs.slice(0, 2)));
  pass('无 /api|/v1 请求', apiRes.length === 0, apiRes.join(','));
} catch (e) {
  console.error('SMOKE EXCEPTION', e);
  results.push({ name: 'exception', ok: false, detail: String(e) });
} finally {
  try { await cdp?.send('Browser.close'); } catch {}
  try { browser.proc.kill('SIGKILL'); } catch {}
}
const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} PASS, ${failed.length} FAIL`);
process.exit(failed.length ? 1 : 0);