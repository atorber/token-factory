// P12–P14 扩展流程冒烟（新建/绑定/发布/授权/保障/Key/撤销/身份/去重/M11）。运行：
// TF_BASE=http://127.0.0.1:18391 node src/v3/pages/services/smoke-flows.mjs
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
async function text(cdp) { return cdp.text(); }
async function waitFor(cdp, fn, timeout = 4500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await cdp.eval(fn)) return true;
    await sleep(120);
  }
  return false;
}
async function closeDrawer(cdp) {
  if (await has(cdp, '[data-testid="app-detail-drawer"]')) {
    await cdp.click('[data-testid="app-detail-drawer"] button[aria-label="关闭"]');
  } else if (await has(cdp, '[data-testid="service-detail-drawer"]')) {
    await cdp.click('[data-testid="service-detail-drawer"] button[aria-label="关闭"]');
  } else if (await has(cdp, '[data-testid="request-detail-drawer"]')) {
    await cdp.click('[data-testid="request-detail-drawer"] button[aria-label="关闭"]');
  }
  await sleep(300);
}

const browser = launch({ port: 9337 });
let cdp;
try {
  await sleep(800);
  cdp = await newTab(9337);

  // ===== 1. 新建服务 + 调用标识校验 + 绑定/摘除/发布/启停 =====
  await cdp.navigate(BASE + '/services/bindings');
  await sleep(500);
  await cdp.click('[data-testid="btn-new-service"]');
  await sleep(300);
  pass('新建服务弹窗打开', await has(cdp, '[data-testid="new-service-modal"]'));
  await cdp.fill('[data-testid="new-service-callid"]', 'Qwen3-Bad');
  await sleep(200);
  let t = await text(cdp);
  pass('调用标识大写校验提示', t.includes('必须小写'), '');
  await cdp.click('[data-testid="btn-create-service-submit"]');
  await sleep(200);
  t = await text(cdp);
  pass('调用标识非法提交被阻止并保留草稿', await has(cdp, '[data-testid="new-service-modal"]') && (await cdp.eval(`document.querySelector('[data-testid="new-service-callid"]').value`)) === 'Qwen3-Bad', '');
  await cdp.fill('[data-testid="new-service-callid"]', 'qwen3-32b');
  await sleep(200);
  t = await text(cdp);
  pass('调用标识唯一校验提示', t.includes('已被占用'), '');
  await cdp.fill('[data-testid="new-service-callid"]', 'qwen3-32b-v2');
  await cdp.fill('[data-testid="new-service-displayname"]', 'Qwen3-32B V2 推理服务');
  await sleep(200);
  t = await text(cdp);
  pass('同版本无可用产线提示', t.includes('暂无产线') || t.includes('暂不可绑定'), '');
  await cdp.click('[data-testid="btn-create-service-submit"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="service-detail-drawer"]')`, 2500);
  await sleep(300);
  t = await text(cdp);
  pass('新建服务为草稿并打开详情', t.includes('草稿') && t.includes('qwen3-32b-v2'), '');
  const newSvcId = await cdp.eval(`window.__v3.getState().services.find(s => s.callId === 'qwen3-32b-v2')?.id || ''`);
  pass('新服务策略默认按产能 v1', await cdp.eval(`(() => { const s = window.__v3.getState().services.find(x => x.callId === 'qwen3-32b-v2'); return !!s && s.policy.type === 'capacity' && s.policy.version === 1; })()`));
  await cdp.click('[data-testid="btn-publish-service"]');
  await sleep(400);
  t = await text(cdp);
  pass('无健康产线发布失败并显示具体原因', t.includes('至少需要一条同版本运行中且健康端点的产线'), '');
  await closeDrawer(cdp);

  // S01 摘除 L02 / 尝试绑定异版本 L03 失败 / 重新绑定 L02
  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(350);
  await cdp.eval(`document.querySelector('[data-testid="bound-line-L02"] [data-testid="btn-unbind-line"]').click()`);
  await sleep(250);
  pass('摘除产线确认框打开', await has(cdp, '[data-testid="unbind-line-confirm"]'));
  await cdp.click('[data-testid="btn-unbind-line-confirm"]');
  await sleep(450);
  t = await text(cdp);
  pass('S01 摘除 L02 成功（不再显示 L02 行）', !(await cdp.eval(`!!document.querySelector('[data-testid="bound-line-L02"]')`)), '');
  await selectVal(cdp, '[data-testid="bind-line-select"]', 'L03');
  await cdp.click('[data-testid="btn-bind-line"]');
  await sleep(400);
  t = await text(cdp);
  pass('绑定异版本产线显示具体失败原因', t.includes('模型版本') && t.includes('禁止绑定'), (t.match(/产线 L03[^\n]*/) || [''])[0]);
  await selectVal(cdp, '[data-testid="bind-line-select"]', 'L02');
  await cdp.click('[data-testid="btn-bind-line"]');
  await sleep(450);
  pass('S01 重新绑定 L02 成功', await cdp.eval(`!!document.querySelector('[data-testid="bound-line-L02"]')`));
  await closeDrawer(cdp);

  // 新服务 S03 绑定 L02（先摘除 S01 × L02），发布，停用/启用
  await cdp.click('[data-testid="service-row-S01"]');
  await sleep(350);
  await cdp.eval(`document.querySelector('[data-testid="bound-line-L02"] [data-testid="btn-unbind-line"]').click()`);
  await sleep(250);
  await cdp.click('[data-testid="btn-unbind-line-confirm"]');
  await sleep(400);
  await closeDrawer(cdp);
  await cdp.navigate(BASE + `/services/bindings?id=${newSvcId}`);
  await sleep(500);
  pass('新服务详情深链打开', await has(cdp, '[data-testid="service-detail-drawer"]'));
  await selectVal(cdp, '[data-testid="bind-line-select"]', 'L02');
  await cdp.click('[data-testid="btn-bind-line"]');
  await sleep(450);
  pass('新服务绑定 L02 成功', await cdp.eval(`!!document.querySelector('[data-testid="bound-line-L02"]')`));
  await cdp.click('[data-testid="btn-publish-service"]');
  await sleep(450);
  t = await text(cdp);
  pass('新服务发布成功变为已启用', t.includes('已启用') && !(await has(cdp, '[data-testid="btn-publish-service"]')));
  await cdp.click('[data-testid="btn-toggle-service"]');
  await sleep(250);
  await cdp.click('[data-testid="btn-toggle-service-confirm"]');
  await sleep(450);
  t = await text(cdp);
  pass('服务停用成功', t.includes('已停用') && await has(cdp, '[data-testid="btn-publish-service"]'));
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  // 停用服务后试验拒绝原因（若该服务无授权应用，选择 A01 会先触发未授权；这里只验证可提交）
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', '停用服务测试');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 3000);
  await sleep(200);
  pass('停用/未授权服务在线体验返回可读拒绝原因', await cdp.eval(`document.body.innerText.includes('NOT_AUTHORIZED') || document.body.innerText.includes('SERVICE_DISABLED')`));
  // 重新启用
  await cdp.click('[data-testid="tab-lines"]');
  await sleep(200);
  await cdp.click('[data-testid="btn-publish-service"]');
  await sleep(400);
  await closeDrawer(cdp);

  // ===== 2. P13 新建应用、授权、保障余量、重复授权、TPM 冲突、Key =====
  await cdp.navigate(BASE + '/services/apps');
  await sleep(500);
  await cdp.click('[data-testid="btn-new-app"]');
  await sleep(300);
  await cdp.fill('[data-testid="new-app-name"]', '新业务助手');
  await cdp.fill('[data-testid="new-app-dept"]', '运营部');
  await cdp.click('[data-testid="btn-create-app-submit"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="app-detail-drawer"]')`, 2500);
  await sleep(350);
  t = await text(cdp);
  pass('创建应用 A04 并打开详情（空授权）', t.includes('A04') && t.includes('尚未授权任何模型服务'), '');
  const appId = await cdp.eval(`window.__v3.getState().apps.find(a => a.name === '新业务助手')?.id || ''`);

  // 新增授权：共享 S02 成功
  await cdp.click('[data-testid="btn-grant-service"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="grant-service-select"]', 'S02');
  await selectVal(cdp, '[data-testid="grant-mode-select"]', 'shared');
  await cdp.click('[data-testid="btn-submit-grant"]');
  await sleep(500);
  t = await text(cdp);
  pass('新增共享授权成功', t.includes('共享授权') && t.includes('S02'), '');

  // 重复授权本地校验
  await cdp.click('[data-testid="btn-grant-service"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="grant-service-select"]', 'S02');
  await cdp.click('[data-testid="btn-submit-grant"]');
  await sleep(300);
  t = await text(cdp);
  pass('同 app×service 重复授权被阻止并保留草稿', await has(cdp, '[data-testid="new-grant-modal"]') && t.includes('唯一'), '');
  await cdp.eval(`document.querySelector('[data-testid="new-grant-modal"] button[aria-label="关闭"]').click()`);
  await sleep(250);

  // 保障超余量拒绝（GAP），保留草稿；调整后可成功
  await cdp.click('[data-testid="btn-grant-service"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="grant-service-select"]', 'S01');
  await selectVal(cdp, '[data-testid="grant-mode-select"]', 'guarantee');
  await sleep(200);
  await cdp.fill('[data-testid="grant-input"]', '120000');
  await cdp.fill('[data-testid="grant-output"]', '24000');
  await cdp.fill('[data-testid="grant-tpm"]', '2400000');
  await cdp.click('[data-testid="btn-submit-grant"]');
  await sleep(500);
  t = await text(cdp);
  pass('保障超余量拒绝并提示缺口、保留草稿', await has(cdp, '[data-testid="new-grant-modal"]') && t.includes('超出可分配余量'), (t.match(/保障量超出[^\n]*/) || [''])[0]);
  await cdp.fill('[data-testid="grant-input"]', '10000');
  await cdp.fill('[data-testid="grant-output"]', '2000');
  await cdp.eval(`document.querySelector('[data-testid="grant-allow-borrow"]').click()`);
  await sleep(150);
  await cdp.click('[data-testid="btn-submit-grant"]');
  await sleep(500);
  t = await text(cdp);
  pass('保障授权创建成功并可借用', !(await has(cdp, '[data-testid="new-grant-modal"]')) && t.includes('保障授权') && t.includes('允许借用'), '');
  pass('保障后 A04 可借上限按未使用保障显示', t.includes('借用上限（可借）') && t.includes('10,000 / 2,000'), '');

  // TPM 低于保障下限冲突
  await cdp.eval(`(() => { const cards = [...document.querySelectorAll('.svc-grant-card')]; const card = cards.find(c => c.innerText.includes('S01')); card.querySelector('[data-testid="btn-edit-grant"]').click(); })()`);
  await sleep(350);
  await cdp.fill('[data-testid="edit-grant-tpm"]', '100000');
  await sleep(200);
  t = await text(cdp);
  pass('TPM 低于保障下限有前端提示', t.includes('低于保障需求下限'), '');
  await cdp.click('[data-testid="btn-save-grant"]');
  await sleep(400);
  t = await text(cdp);
  pass('TPM 低于保障下限保存被拒绝并保留草稿', await has(cdp, '[data-testid="edit-grant-modal"]') && t.includes('低于保障需求下限'), '');
  await cdp.fill('[data-testid="edit-grant-tpm"]', '2400000');
  await cdp.click('[data-testid="btn-save-grant"]');
  await sleep(400);
  pass('修正 TPM 后保存授权成功', !(await has(cdp, '[data-testid="edit-grant-modal"]')));

  // Key 发放、轮换、禁用（新应用 A04）
  await cdp.click('[data-testid="app-tab-keys"]');
  await sleep(300);
  pass('新应用空 Key 状态', (await text(cdp)).includes('尚未发放 API Key'));
  await cdp.click('[data-testid="btn-issue-key"]');
  await sleep(250);
  await cdp.fill('[data-testid="issue-key-name"]', 'A04 生产 Key');
  await cdp.click('[data-testid="btn-issue-key-confirm"]');
  await sleep(500);
  let revealText = await text(cdp);
  const secret1 = await cdp.eval(`document.querySelector('[data-testid="secret-value"]')?.innerText || ''`);
  pass('A04 发放 Key 并首次展示完整值', await has(cdp, '[data-testid="secret-reveal-modal"]') && secret1.startsWith('tf-demo-a04-'), secret1.slice(0, 18) + '…');
  await cdp.click('[data-testid="btn-close-reveal"]');
  await sleep(350);
  revealText = await text(cdp);
  pass('A04 Key 关闭后仅尾号', !revealText.includes(secret1) && revealText.includes('••••'), '');
  await cdp.click('[data-testid="btn-rotate-key"]');
  await sleep(250);
  await cdp.click('[data-testid="btn-rotate-key-confirm"]');
  await sleep(500);
  const secret2 = await cdp.eval(`document.querySelector('[data-testid="secret-value"]')?.innerText || ''`);
  pass('轮换 Key 生成新值并展示一次', await has(cdp, '[data-testid="secret-reveal-modal"]') && secret2.startsWith('tf-demo-a04-') && secret2 !== secret1, secret2.slice(0, 18) + '…');
  await cdp.click('[data-testid="btn-close-reveal"]');
  await sleep(350);
  t = await text(cdp);
  pass('轮换后旧 Key 为已轮换、新 Key 启用中', t.includes('已轮换') && t.includes('启用中'), '');
  const keysState = await cdp.eval(`window.__v3.getState().apps.find(a => a.id === ${JSON.stringify(appId)}).keys.map(k => k.status + ':' + k.id)`);
  pass('A04 Key ID 唯一（底座 seq 兼容）', new Set(keysState.map((x) => x.split(':')[1])).size === keysState.length, keysState.join(', '));
  await cdp.click('[data-testid="btn-disable-key"]');
  await sleep(250);
  await cdp.click('[data-testid="btn-disable-key-confirm"]');
  await sleep(400);
  t = await text(cdp);
  pass('A04 Key 禁用成功', t.includes('已禁用') && !(await has(cdp, '[data-testid="btn-disable-key"]')));
  await closeDrawer(cdp);

  // ===== 3. M11：A01 在线体验 1000/700/200 → 1,200 Token / 70% / 用量摘要 =====
  await cdp.navigate(BASE + '/services/bindings?id=S01');
  await sleep(500);
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(300);
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', 'M11 验收请求：1000/700/200');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 5000);
  await sleep(250);
  t = await text(cdp);
  pass('M11 在线体验结果 1000/700/200 与总 Token 1,200', t.includes('1,000') && t.includes('700') && t.includes('200') && t.includes('1,200') && t.includes('70%'), '');
  await cdp.click('[data-testid="btn-trial-view-request"]');
  await sleep(500);
  pass('P14 新请求立即可查并打开详情', await has(cdp, '[data-testid="page-P14"]') && await has(cdp, '[data-testid="request-detail-drawer"]'));
  t = await text(cdp);
  pass('P14 详情读取用量 1,200 与命中率 70% 及实际产线', t.includes('1,200') && t.includes('70%') && t.includes('实际产线'));
  pass('P14 详情可跳转应用与服务', await has(cdp, '[data-testid="btn-open-app"]') && await has(cdp, '[data-testid="btn-open-service"]'));
  await closeDrawer(cdp);

  await cdp.navigate(BASE + '/services/apps?id=A01');
  await sleep(500);
  await cdp.click('[data-testid="app-tab-usage"]');
  await sleep(350);
  t = await text(cdp);
  pass('P13 用量摘要显示今日总产量 1,200 与命中率 70%', t.includes('1,200') && t.includes('70%'), '');
  pass('P13 用量摘要含昨日 400,000 受理（A01）', t.includes('400,000') && t.includes('昨日用量摘要'), '');
  pass('P13 用量页仍无成本/费用字段', !t.includes('成本') && !t.includes('费用') && !t.includes('¥'), '');
  await closeDrawer(cdp);

  // ===== 4. 撤销授权 → 释放保障 / 借用回收中 / 应用负责人动态失效 =====
  await cdp.click('[data-testid="app-row-A01"]');
  await sleep(400);
  await cdp.click('[data-testid="btn-revoke-grant"]');
  await sleep(300);
  t = await text(cdp);
  pass('撤销确认框列出关联保障与借用回收影响', t.includes('关联保障') && t.includes('活动借用') && t.includes('回收中'), '');
  await cdp.click('[data-testid="btn-revoke-grant-confirm"]');
  await sleep(500);
  const afterRevoke = await cdp.eval(`(() => { const st = window.__v3.getState(); const g = st.grants.find(x => x.id === 'GR-A01-S01'); const gu = st.guarantees.find(x => x.id === 'G-01'); const br = st.borrows.find(x => x.id === 'BR-01'); return { grant: g?.status, guarantee: gu?.status, borrow: br?.status }; })()`);
  pass('撤销后授权已撤销、保障已释放、借用回收中', afterRevoke.grant === 'revoked' && afterRevoke.guarantee === 'released' && afterRevoke.borrow === 'reclaiming', JSON.stringify(afterRevoke));
  await closeDrawer(cdp);

  await cdp.eval(`window.__v3.setIdentity('appowner')`);
  await sleep(350);
  await cdp.navigate(BASE + '/services/bindings');
  await sleep(700);
  t = await text(cdp);
  pass('撤权后应用负责人 P12 无可见服务并提示', t.includes('暂无可访问的模型服务') && !t.includes('qwen3-32b'), '');
  await cdp.navigate(BASE + '/services/bindings?id=S01');
  await sleep(700);
  t = await text(cdp);
  pass('撤权后应用负责人深链服务被拦截回列表', await has(cdp, '[data-testid="page-P12"]') && !(await has(cdp, '[data-testid="service-detail-drawer"]')) && await has(cdp, '[data-testid="toast"]'), '');
  await cdp.navigate(BASE + '/services/apps?id=A02');
  await sleep(700);
  t = await text(cdp);
  pass('应用负责人深链他人应用被拦截回列表并提示', await has(cdp, '[data-testid="page-P13"]') && !(await has(cdp, '[data-testid="app-detail-drawer"]')) && t.includes('智能客服') && !t.includes('知识问答') && await has(cdp, '[data-testid="toast"]'), '');
  await cdp.navigate(BASE + '/services/apps?id=A01');
  await sleep(600);
  await cdp.click('[data-testid="app-tab-trial"]');
  await sleep(350);
  t = await text(cdp);
  pass('撤权后应用负责人 P13 在线体验给出受限说明', await has(cdp, '[data-testid="app-detail-drawer"]') && t.includes('没有有效服务授权'), '');
  await cdp.navigate(BASE + '/services/requests');
  await sleep(600);
  const ownOnly = await cdp.eval(`(() => { const st = window.__v3.getState(); const own = st.requests.filter(r => r.appId === 'A01').map(r => r.id); return [...document.querySelectorAll('[data-testid="request-row"]')].every(r => own.includes(r.getAttribute('data-request-id'))); })()`);
  t = await text(cdp);
  pass('撤权后 P14 仍仅含 A01 自身请求且不泄露', ownOnly && !t.includes('知识问答') && !t.includes('智能办公'), '');

  // ===== 5. 无健康端点失败（重置后停掉 L01/L02，按产能策略） =====
  await cdp.eval(`window.__v3.resetScenario()`);
  await cdp.eval(`window.__v3.setIdentity('operator')`);
  await sleep(400);
  await cdp.eval(`window.__v3.actions.stopLine({lineId:'L01'})`);
  await cdp.eval(`window.__v3.actions.stopLine({lineId:'L02'})`);
  await sleep(300);
  await cdp.navigate(BASE + '/services/bindings?id=S01');
  await sleep(600);
  await cdp.click('[data-testid="tab-trial"]');
  await sleep(350);
  await selectVal(cdp, '[data-testid="trial-app-select"]', 'A01');
  await cdp.fill('[data-testid="trial-prompt"]', '无健康端点测试');
  await cdp.click('[data-testid="btn-send-trial"]');
  await waitFor(cdp, `!!document.querySelector('[data-testid="trial-result"]')`, 3000);
  await sleep(250);
  t = await text(cdp);
  pass('失败原因：无健康端点 NO_HEALTHY_ENDPOINT', t.includes('NO_HEALTHY_ENDPOINT') && t.includes('无健康端点'), '');
  await cdp.eval(`window.__v3.resetScenario()`);
  await sleep(300);

  const badConsole = cdp.console.filter((c) => c.type === 'error');
  pass('扩展流程无 console error', badConsole.length === 0, badConsole.map((c) => c.args).join(' | ').slice(0, 200));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n== 汇总：${results.length - failed.length}/${results.length} 通过 ==`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(` - ${f.name} ${f.detail ? '· ' + f.detail : ''}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error('SMOKE-FLOWS ERROR:', e);
  process.exitCode = 1;
} finally {
  try { cdp?.ws.close(); } catch { /* noop */ }
  try { browser.proc.kill('SIGKILL'); } catch { /* noop */ }
}