// P12–P14 冒烟脚本（本地预览 + Chrome CDP，无外部依赖）。运行：
// TF_BASE=http://127.0.0.1:18291 node src/v3/pages/services/smoke.mjs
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
async function bodyText(cdp) { return cdp.text(); }
async function has(cdp, sel) { return cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`); }
async function waitFor(cdp, fn, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await cdp.eval(fn)) return true;
    await sleep(120);
  }
  return false;
}

const browser = launch({ port: 9333 });
let cdp;
try {
  await sleep(800);
  cdp = await newTab(9333);
  await cdp.navigate(BASE + '/services/bindings');
  await sleep(600);

  let text = await bodyText(cdp);
  pass('P12 页面渲染', await has(cdp, '[data-testid="page-P12"]'), text.slice(0, 40).replace(/\n/g, ' '));
  pass('P12 服务列表含 S01/S02', text.includes('qwen3-32b') && text.includes('deepseek-v3'));
  pass('P12 容量显示 100,000 / 20,000 等', text.includes('180,000') || text.includes('100,000'));

  // 策略 tab
  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(400);
  pass('P12 详情抽屉打开', await has(cdp, '[data-testid="service-detail-drawer"]'));
  pass('P12 Tab 测试 id 存在', await has(cdp, '[data-testid="tab-lines"]') && await has(cdp, '[data-testid="tab-policy"]') && await has(cdp, '[data-testid="tab-grants"]') && await has(cdp, '[data-testid="tab-trial"]'));
  text = await bodyText(cdp);
  pass('P12 详情含接入地址与调用标识', text.includes('mock://gateway/v1/qwen3-32b') && text.includes('qwen3-32b'));

  await cdp.click('[data-testid="tab-policy"]');
  await sleep(300);
  text = await bodyText(cdp);
  pass('P12 策略预览 55.56%/44.44%', text.includes('55.56%') && text.includes('44.44%'));

  // 策略演练：默认按产能 9 次 = 5:4
  await cdp.fill('[data-testid="drill-count"]', '9');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="drill-summary"]')`, 5000);
  text = await bodyText(cdp);
  pass('P12 演练按产能 9 次 = 5:4', text.includes('L01 5 次') && text.includes('L02 4 次'), (text.match(/模拟发送 9 次：[^\n]+/) || [''])[0]);

  // 轮询 4 次 = 2:2
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'round_robin');
  await sleep(200);
  await cdp.click('[data-testid="btn-policy-save"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="policy-ok"]')`, 3000);
  await cdp.fill('[data-testid="drill-count"]', '4');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P12 演练轮询 4 次 = 2:2', text.includes('L01 2 次') && text.includes('L02 2 次'), (text.match(/轮询）模拟发送 4 次：[^\n]+/) || [''])[0]);

  // 加权 3:1 完整周期（4 次）= 3:1
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'weighted');
  await sleep(200);
  await cdp.fill('[data-testid="weight-input-L01"]', '3');
  await cdp.fill('[data-testid="weight-input-L02"]', '1');
  await sleep(200);
  text = await bodyText(cdp);
  pass('P12 加权归一比例 3:1', text.includes('L01 3 : L02 1'), '');
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await cdp.fill('[data-testid="drill-count"]', '4');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P12 演练加权 3:1 完整周期 = 3:1', text.includes('L01 3 次') && text.includes('L02 1 次'), (text.match(/加权轮询）模拟发送 4 次：[^\n]+/) || [''])[0]);

  // 指定产线 + L02 离线失败
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'pinned');
  await sleep(200);
  await selectVal(cdp, '[data-testid="policy-pinned-line-select"]', 'L02');
  await sleep(200);
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:true})`);
  await sleep(400);
  text = await bodyText(cdp);
  pass('P12 指定产线离线预览警告', text.includes('指定产线 L02 当前不可用'), '');
  await cdp.fill('[data-testid="drill-count"]', '2');
  await cdp.click('[data-testid="btn-policy-drill"]');
  await sleep(600);
  text = await bodyText(cdp);
  pass('P12 指定产线离线明确失败', text.includes('PINNED_LINE_UNAVAILABLE') || text.includes('2 次被拒绝'), (text.match(/模拟发送 2 次：[^\n]+/) || [''])[0]);
  await cdp.eval(`window.__v3.actions.setFault({fault:'l02Fault',on:false})`);
  await sleep(300);

  // 恢复按产能策略
  await selectVal(cdp, '[data-testid="policy-type-select"]', 'capacity');
  await sleep(200);
  await cdp.click('[data-testid="btn-policy-save"]');
  await sleep(400);

  // 在线体验发送（输入 1000/700/200）
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  pass('P12 在线体验控件存在', await has(cdp, '[data-testid="trial-app-select"]') && await has(cdp, '[data-testid="trial-prompt"]') && await has(cdp, '[data-testid="btn-send-trial"]'));
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await selectVal(cdp, '[data-testid="trial-service-select"]', 'S01');
  await cdp.fill('[data-testid="trial-prompt"]', '冒烟测试提示词：请介绍 V3 演示。');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 5000);
  await sleep(300);
  text = await bodyText(cdp);
  const traceMatch = text.match(/TRC-\d+-(\d+)/);
  const reqNoMatch = text.match(/REQ-UI-[A-Z0-9-]+/);
  pass('P12 在线体验结果含产线/用量/追踪号', text.includes('实际产线') && text.includes('1,000') && text.includes('700') && text.includes('200') && /TRC-/.test(text), `${reqNoMatch ? reqNoMatch[0] : ''} ${traceMatch ? traceMatch[0] : ''}`);
  const trialReqNo = reqNoMatch ? reqNoMatch[0] : '';
  pass('P12 发送结果命中率 70%', text.includes('70%'));
  await cdp.click('[data-testid="btn-replay-request"]');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P12 重放同请求号已去重', text.includes('已去重') && text.includes('不重复计量'), (text.match(/同请求号[^\n]+已去重[^\n]*/) || [''])[0]);

  // 查看请求记录
  await cdp.click('[data-testid="btn-trial-view-request"]');
  await sleep(500);
  pass('P12 → P14 跳转打开请求详情', await has(cdp, '[data-testid="page-P14"]') && await has(cdp, '[data-testid="request-detail-drawer"]'));
  text = await bodyText(cdp);
  pass('P14 详情隐藏 Key 与原始提示词', text.includes('完整 Key 已隐藏') && text.includes('原始提示词') && !text.includes('冒烟测试提示词：请介绍 V3 演示。'));
  pass('P14 详情含追踪号/复制按钮', await has(cdp, '[data-testid="btn-copy-trace"]') && /TRC-/.test(text));

  // 同请求号仅一条记录：搜索 requestNo
  await cdp.click('[data-testid="request-detail-drawer"] button[aria-label="关闭"]');
  await sleep(300);
  await cdp.fill('[data-testid="request-search"]', trialReqNo);
  await sleep(400);
  const rowCount = await cdp.eval(`document.querySelectorAll('[data-testid="request-row"]').length`);
  pass('P14 同请求号只统计一条记录', rowCount === 1, `rows=${rowCount} reqNo=${trialReqNo}`);

  // 清空筛选：默认 4 条汇总样本
  await cdp.fill('[data-testid="request-search"]', '');
  await sleep(400);
  await selectVal(cdp, '[data-testid="request-status-filter"]', 'sample');
  await sleep(400);
  const sampleRows = await cdp.eval(`document.querySelectorAll('[data-testid="request-row"]').length`);
  text = await bodyText(cdp);
  pass('P14 昨日 4 条汇总样本可查并标注已计入汇总', sampleRows === 4 && text.includes('已计入汇总'), `sampleRows=${sampleRows}`);
  await selectVal(cdp, '[data-testid="request-status-filter"]', 'all');
  await sleep(300);

  // 失败原因：应用未授权（S02 × A01）
  await cdp.navigate(BASE + '/services/bindings?id=S02');
  await sleep(600);
  pass('P12?=S02 深链打开详情', await has(cdp, '[data-testid="service-detail-drawer"]'));
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', '未授权测试');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 3000);
  await sleep(200);
  text = await bodyText(cdp);
  pass('失败原因：应用未授权 NOT_AUTHORIZED', text.includes('NOT_AUTHORIZED') && text.includes('未授权该服务'), '');

  // P13 业务应用
  await cdp.navigate(BASE + '/services/apps');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P13 页面与列表渲染', await has(cdp, '[data-testid="page-P13"]') && text.includes('智能客服') && text.includes('知识问答') && text.includes('智能办公'));
  pass('P13 无成本/费用字段', !text.includes('成本') && !text.includes('费用') && !text.includes('¥'), '');
  await cdp.click('[data-testid="app-row-A01"]');
  await sleep(400);
  pass('P13 详情抽屉打开', await has(cdp, '[data-testid="app-detail-drawer"]'));
  text = await bodyText(cdp);
  pass('P13 A01 可借上限 30,000/6,000', text.includes('30,000 / 6,000'), '');
  pass('P13 存在新增授权/编辑/撤销/借用按钮', await has(cdp, '[data-testid="btn-grant-service"]') && await has(cdp, '[data-testid="btn-edit-grant"]') && await has(cdp, '[data-testid="btn-revoke-grant"]') && await has(cdp, '[data-testid="btn-toggle-borrow"]'));

  // A02 禁借展示
  await cdp.click('[data-testid="app-detail-drawer"] button[aria-label="关闭"]');
  await sleep(300);
  await cdp.click('[data-testid="app-row-A02"]');
  await sleep(400);
  text = await bodyText(cdp);
  pass('P13 A02 禁借展示且可借上限为 0', text.includes('禁止借用') && text.includes('原应用未开启借用许可') && text.includes('0 / 0'), '');
  await cdp.click('[data-testid="app-detail-drawer"] button[aria-label="关闭"]');
  await sleep(300);

  // A01 保障回升：回收中/停止新增借用
  await cdp.eval(`window.__v3.actions.setFault({fault:'guaranteeRecover',on:true})`);
  await sleep(400);
  await cdp.click('[data-testid="app-row-A01"]');
  await sleep(400);
  text = await bodyText(cdp);
  pass('P13 保障回升显示停止新增借用与回收中', text.includes('已停止新增借用') && text.includes('回收中'), '');
  await cdp.eval(`window.__v3.actions.setFault({fault:'guaranteeRecover',on:false})`);
  await sleep(400);

  // Key 发放/轮换/禁用，完整值仅一次展示
  await cdp.click('[data-testid="app-tab-keys"]');
  await sleep(300);
  pass('P13 Key 页存在发放/轮换/禁用按钮', await has(cdp, '[data-testid="btn-issue-key"]') && await has(cdp, '[data-testid="btn-rotate-key"]') && await has(cdp, '[data-testid="btn-disable-key"]'));
  text = await bodyText(cdp);
  pass('P13 Key 列表仅显示尾号', text.includes('tf-demo-a01-••••-k9f2') && !text.includes('tf-demo-a01-7f3c9a2e-k9f2'), '');
  await cdp.click('[data-testid="btn-issue-key"]');
  await sleep(300);
  await cdp.fill('[data-testid="issue-key-name"]', '冒烟 Key');
  await cdp.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P13 发放 Key 完整值仅展示一次', await has(cdp, '[data-testid="secret-reveal-modal"]') && /tf-demo-a01-\d+[0-9a-f]+-[a-z0-9]+/.test(text), '');
  await cdp.click('[data-testid="btn-close-reveal"]');
  await sleep(400);
  text = await bodyText(cdp);
  pass('P13 关闭后完整值消失仅尾号', !text.includes('tf-demo-a01-0001') && text.includes('••••'), '');

  // 禁用 A01 原 Key -> 调用 KEY_DISABLED
  // 先禁用新 Key 与原 Key，保证无启用 Key
  const disableCount = await cdp.eval(`document.querySelectorAll('[data-testid="btn-disable-key"]').length`);
  for (let i = 0; i < disableCount; i++) {
    await cdp.click('[data-testid="btn-disable-key"]');
    await sleep(250);
    if (await has(cdp, '[data-testid="btn-disable-key-confirm"]')) {
      await cdp.click('[data-testid="btn-disable-key-confirm"]');
      await sleep(350);
    }
  }
  text = await bodyText(cdp);
  pass('P13 禁用 Key 后状态为已禁用', text.includes('已禁用') && !(await has(cdp, '[data-testid="btn-disable-key"]')));

  // P12 trial KEY_DISABLED
  await cdp.navigate(BASE + '/services/bindings?id=S01');
  await sleep(500);
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', 'Key 禁用测试');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 3000);
  await sleep(200);
  text = await bodyText(cdp);
  pass('失败原因：Key 禁用 KEY_DISABLED', text.includes('KEY_DISABLED') && text.includes('无可用 API Key'), '');

  // 限流：发放新 Key，编辑授权 RPM=1，再连续发送 2 次
  await cdp.navigate(BASE + '/services/apps?id=A01');
  await sleep(500);
  await cdp.click('[data-testid="app-tab-keys"]');
  await sleep(300);
  await cdp.click('[data-testid="btn-issue-key"]');
  await sleep(250);
  await cdp.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(450);
  if (await has(cdp, '[data-testid="btn-close-reveal"]')) {
    await cdp.click('[data-testid="btn-close-reveal"]');
    await sleep(250);
  }
  await cdp.click('[data-testid="app-tab-grants"]');
  await sleep(300);
  await cdp.click('[data-testid="btn-edit-grant"]');
  await sleep(300);
  await cdp.fill('[data-testid="edit-grant-rpm"]', '1');
  await cdp.click('[data-testid="btn-save-grant"]');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P13 编辑授权限流 RPM=1 保存', text.includes('1 / 6,000,000') || text.includes('RPM 1'), '');

  await cdp.navigate(BASE + '/services/bindings?id=S01');
  await sleep(500);
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', '限流测试 1');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 5000);
  await sleep(250);
  await cdp.fill('[data-testid="trial-prompt"]', '限流测试 2');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `document.querySelector('[data-testid="trial-result"]') && document.body.innerText.includes('RATE_LIMIT')`, 4000);
  await sleep(250);
  text = await bodyText(cdp);
  pass('失败原因：RPM 限流 RATE_LIMIT', text.includes('RATE_LIMIT') && text.includes('触发 RPM 限流'), (text.match(/触发 RPM 限流[^\n]*/) || [''])[0]);

  // 恢复 RPM 600
  await cdp.navigate(BASE + '/services/apps?id=A01');
  await sleep(500);
  await cdp.click('[data-testid="btn-edit-grant"]');
  await sleep(300);
  await cdp.fill('[data-testid="edit-grant-rpm"]', '600');
  await cdp.click('[data-testid="btn-save-grant"]');
  await sleep(400);

  // P14 深链 ?id= 与丢失对象
  const reqListText = await cdp.eval(`window.__v3.getState().requests.filter(r => r.requestNo.startsWith('REQ-UI-')).map(r => r.id).join(',')`);
  const firstUiReq = reqListText.split(',').filter(Boolean).pop();
  await cdp.navigate(BASE + `/services/requests?id=${firstUiReq}`);
  await sleep(600);
  pass('P14 ?id= 深链定位详情', await has(cdp, '[data-testid="request-detail-drawer"]'), firstUiReq || '');
  await cdp.navigate(BASE + '/services/requests?id=REQ-NOT-EXIST');
  await sleep(700);
  pass('P14 丢失对象回列表并 toast 说明', !(await has(cdp, '[data-testid="request-detail-drawer"]')) && await has(cdp, '[data-testid="toast"]'), (await cdp.eval(`document.querySelector('[data-testid="toast"]')?.innerText || ''`)));

  // 应用负责人身份
  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(300);
  await cdp.navigate(BASE + '/services/apps');
  await sleep(600);
  text = await bodyText(cdp);
  pass('P13 应用负责人仅见 A01，无创建按钮', text.includes('智能客服') && !text.includes('知识问答') && !(await has(cdp, '[data-testid="btn-new-app"]')), '');
  await cdp.click('[data-testid="app-row-A01"]');
  await sleep(400);
  const noGrantOps = !(await has(cdp, '[data-testid="btn-grant-service"]')) && !(await has(cdp, '[data-testid="btn-revoke-grant"]')) && !(await has(cdp, '[data-testid="btn-edit-grant"]'));
  await cdp.click('[data-testid="app-tab-keys"]');
  await sleep(350);
  pass('P13 应用负责人不可授权/撤权，可管理 Key', noGrantOps && await has(cdp, '[data-testid="btn-issue-key"]') && await has(cdp, '[data-testid="btn-rotate-key"]'), '');
  await cdp.click('[data-testid="app-tab-usage"]');
  await sleep(350);
  text = await bodyText(cdp);
  pass('P13 应用负责人用量无成本', !text.includes('成本') && !text.includes('费用') && !text.includes('¥'), '');

  await cdp.navigate(BASE + '/services/bindings');
  await sleep(500);
  text = await bodyText(cdp);
  pass('P12 应用负责人仅见 S01 且无新建服务', text.includes('qwen3-32b') && !text.includes('deepseek-v3') && !(await has(cdp, '[data-testid="btn-new-service"]')), '');
  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(350);
  await cdp.click('[data-testid="tab-policy"]');
  await sleep(300);
  pass('P12 应用负责人策略只读（无保存按钮）', !(await has(cdp, '[data-testid="btn-policy-save"]')) && await has(cdp, '[data-testid="policy-type-select"]'), '');
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  text = await bodyText(cdp);
  pass('P12 应用负责人可在线体验已授权服务', await has(cdp, '[data-testid="btn-send-trial"]'), '');

  await cdp.navigate(BASE + '/services/requests?appId=A02');
  await sleep(700);
  text = await bodyText(cdp);
  const appOwnerRows = await cdp.eval(`[...document.querySelectorAll('[data-testid="request-row"]')].map(r => r.getAttribute('data-request-id'))`);
  const stateCheck = await cdp.eval(`(() => { const st = window.__v3.getState(); const own = st.requests.filter(r => r.appId === 'A01').map(r => r.id); return { ownCount: own.length, otherVisible: [...document.querySelectorAll('[data-testid="request-row"]')].some(r => !own.includes(r.getAttribute('data-request-id'))) }; })()`);
  pass('P14 应用负责人按 query 传其他应用仍受限', !stateCheck.otherVisible && await has(cdp, '[data-testid="toast"]'), `rows=${appOwnerRows.length} own=${stateCheck.ownCount}`);

  // console / network 检查
  const badConsole = cdp.console.filter((c) => c.type === 'error');
  pass('无 console error', badConsole.length === 0, badConsole.map((c) => c.args).join(' | ').slice(0, 200));
  const resources = await cdp.eval(`performance.getEntriesByType('resource').map(r => r.name).filter(u => /\\/(api|v1|healthz)(\\/|$)/.test(new URL(u).pathname))`);
  pass('无 /api 或 /v1 请求', resources.length === 0, resources.join(','));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n== 汇总：${results.length - failed.length}/${results.length} 通过 ==`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name} ${f.detail ? '· ' + f.detail : ''}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error('SMOKE ERROR:', e);
  process.exitCode = 1;
} finally {
  try { cdp?.ws.close(); } catch { /* noop */ }
  try { browser.proc.kill('SIGKILL'); } catch { /* noop */ }
}