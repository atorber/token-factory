// Run against a V4 preview: TF_BASE=http://127.0.0.1:18395 node qa/v4/system/browser.mjs
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { once } from 'node:events';
import { BASE, launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';

const chrome = launch({ port: Number(process.env.TF_CDP_PORT ?? 19395) });
let page;

try {
  page = await newTab(chrome.port);
  const verify = async (expression, message) => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await page.eval(expression)) return;
      await sleep(40);
    }
    assert.fail(message);
  };
  const open = async (path, testId) => {
    await page.navigate(BASE + path);
    await verify(`!!document.querySelector('[data-testid="${testId}"]')`, `${path} should show ${testId}`);
  };
  const click = async (selector) => assert(await page.click(selector), `Missing ${selector}`);
  const button = async (label) => assert(await page.clickText(label), `Missing ${label}`);
  const select = (selector, value) => page.eval(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const role = (value) => select('[data-testid="role-select"]', value);
  const rejects = async (action, expected) => {
    const error = await page.eval(`(() => { try { ${action}; } catch (error) { return error.message; } })()`);
    assert.match(error ?? '', expected);
  };
  const self = await page.eval('window.__v4SelfCheck()');
  assert(self.ok, JSON.stringify(self));
  console.log('V4 self-check passed');

  await open('/system/factory', 'page-P29');
  assert.match(await page.text(), /杭州一厂/);
  assert.match(await page.text(), /F01/);
  assert.match(await page.text(), /DC01/);
  await click('[data-testid="edit-factory"]');
  assert(await page.eval('document.querySelector("#factory-center").disabled'));
  await role('operator');
  await verify('!document.querySelector("[data-testid=factory-editor], [data-testid=edit-factory]")', 'Role switch must clear edit dialog');
  await role('admin');
  await click('[data-testid="edit-factory"]');
  await page.fill('#factory-name', '杭州一厂验收');
  await button('保存');
  await verify('document.querySelector("[data-testid=page-P29]").innerText.includes("杭州一厂验收")', 'Factory should update');
  await rejects('window.__v4.actions.updateFactorySettings({ code: "!" })', /工厂编码/);
  await page.eval('window.__v4.actions.registerCenter({ code: "DC-QA", name: "验收中心" })');
  await rejects('window.__v4.actions.updateFactorySettings({ centerId: "DC-QA" })', /已投产/);
  await open('/system/audit', 'page-P31');
  await verify('document.querySelectorAll("[data-audit-id]").length > 6', 'Factory write and failures must be audited');
  await select('#audit-result', '失败');
  await verify('Array.from(document.querySelectorAll("[data-audit-id]")).every((row) => row.innerText.includes("失败"))', 'Result filter');
  await button('查看');
  assert.match(await page.text(), /失败原因/);
  await click('[data-testid="audit-detail"] .v4-modal-close');
  await button('重置筛选');
  await select('#audit-action', '编辑工厂设置');
  await select('#audit-result', '成功');
  await button('查看');
  assert.match(await page.text(), /变更前/);
  assert.match(await page.text(), /变更后/);

  await open('/system/users', 'page-P30');
  await click('[data-user-id="U01"] td:last-child button:last-child');
  await page.fill('#user-status-reason', '验收最后管理员保护');
  await click('button[form="v4-user-form"]');
  await verify('document.querySelector("[role=alert]")?.textContent.includes("必须保留至少一名可用管理员")', 'Last admin stop');
  await click('[data-testid="user-editor"] .v4-modal-close');
  await click('[data-user-id="U01"] td:last-child button:first-child');
  await select('#user-role', 'viewer');
  await button('保存');
  await verify('document.querySelector("[role=alert]")?.textContent.includes("必须保留至少一名可用管理员")', 'Last admin downgrade');
  await click('[data-testid="user-editor"] .v4-modal-close');
  await click('[data-testid="add-user"]');
  await page.fill('#user-name', '验收用户');
  await page.fill('#user-account', 'qa.viewer');
  await page.fill('#user-org', '验收组');
  await button('保存');
  await verify('document.querySelector("[data-testid=page-P30]").innerText.includes("验收用户")', 'Add user');

  await role('operator');
  await verify('!!document.querySelector("[data-testid=page-no-permission]") && !document.querySelector("[data-user-id]")', 'Clear stale user management content');
  assert.equal(await page.eval('!!document.querySelector("[data-testid=nav-item-system-users]")'), false);
  await open('/system/users', 'page-no-permission');
  await rejects('window.__v4.actions.updateFactorySettings({ name: "越权" })', /无权限/);
  await page.eval('window.__v4.actions.createCustomer({ code: "C-QA", name: "审计验收客户" })');
  await page.eval(`window.__v4.tx(() => null, {
    action: "脱敏验收", objectType: "customer", objectId: "C-QA", taskId: "TASK-QA",
    before: "请求正文：验收正文样本", after: "Authorization: Bearer sample-audit-credential",
  })`);
  await open('/system/audit', 'page-P31');
  const ownRows = await page.eval('Array.from(document.querySelectorAll("[data-audit-id]")).map(row => row.innerText)');
  assert(ownRows.length >= 3 && ownRows.every((row) => row.includes('李操作')));
  assert(ownRows.some((row) => row.includes('审计验收客户')));
  await select('#audit-action', '脱敏验收');
  await button('查看');
  const audit = await page.html('[data-testid="page-P31"]');
  assert.match(audit, /TASK-QA/);
  assert.match(audit, /已脱敏/);
  assert.doesNotMatch(audit, /sample-audit-credential|验收正文样本/);
  assert.equal(await page.eval('JSON.stringify(window.__v4.selectors.auditLogs(window.__v4.getState())).includes("sample-audit-credential")'), false);
  await role('viewer');
  await verify('!!document.querySelector("[data-testid=page-no-permission]") && !document.querySelector("[data-audit-id], [data-testid=audit-detail]")', 'Clear stale audit rows and details');
  assert.equal(await page.eval('!!document.querySelector("[data-testid=nav-item-system-audit]")'), false);
  await open('/system/audit', 'page-no-permission');
  await open('/system/factory', 'page-P29');
  assert.equal(await page.eval('!!document.querySelector("[data-testid=edit-factory]")'), false);
  await rejects('window.__v4.actions.createCustomer({ name: "越权" })', /无权限/);

  await role('admin');
  await open('/system/users', 'page-P30');
  await click('[data-user-id="U02"] td:last-child button:last-child');
  await page.fill('#user-status-reason', '验收停用后的日志访问');
  await click('button[form="v4-user-form"]');
  await verify('document.querySelector("[data-user-id=U02]").innerText.includes("启用") && !document.querySelector("[data-testid=user-editor]")', 'Stop operator');
  await role('operator');
  await open('/system/audit', 'page-P31');
  assert.match(await page.text(), /无权限访问/);
  assert.equal(await page.eval('!!document.querySelector("[data-audit-id]")'), false);

  await role('admin');
  await open('/system/factory', 'page-P29');
  await click('[data-testid="scenario-fresh"]');
  await verify('document.querySelector("[data-testid=page-P29]").innerText.includes("尚未创建工厂")', 'Fresh empty state');
  await button('前往算力中心');
  await verify('location.pathname === "/compute/centers"', 'Fresh compute entry');
  await click('[data-testid="demo-reset"]');
  await click('[data-testid="demo-reset-confirm"]');
  await click('[data-testid="scenario-ops"]');
  await open('/system/factory', 'page-P29');
  assert.match(await page.text(), /杭州一厂验收/);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await open('/system/audit', 'page-P31');
  await click('[data-testid="open-sidebar"]');
  await verify('document.querySelector("[data-testid=v4-sidebar]").classList.contains("is-open")', 'Mobile navigation');
  await click('[data-testid="nav-item-system-factory"]');
  await verify('location.pathname === "/system/factory"', 'Mobile system navigation');
  await open('/legacy/v3', 'page-not-found');
  assert.deepEqual(page.network, []);
  assert.deepEqual(page.logs, []);
  console.log('P29–P31 browser checks passed');
} finally {
  page?.ws.close();
  if (chrome.proc.exitCode === null) {
    const exited = once(chrome.proc, 'exit');
    chrome.proc.kill();
    await exited;
  }
  rmSync(chrome.dir, { recursive: true, force: true });
}
