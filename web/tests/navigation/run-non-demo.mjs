// 非演示环境（生产模式自检 + fresh DATA_DIR）验收：登录管理员、按角色落地首页、
// 无流程演示/帮助流程入口、/ops-flow 不可访问、系统管理分组正常。
import { launch, newPage, waitAppReady, hardNavigate, pageInfo, diagnosticsOf, clearDiagnostics, snapshotNav, screenshotJpeg, ensureDir, sleep, BASE } from './lib.mjs';
import { join } from 'node:path';
import { REPO_DIR } from './manifest.mjs';

const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-nondemo-results.json';
const BASE_URL = process.env.TF_BASE || BASE;
const PASSWORD = process.env.TF_ADMIN_PASSWORD || 'qa-admin-pass-2026';

const A = [];
const assert = (id, pass, detail = '') => { A.push({ id, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };

async function main() {
  ensureDir(SHOTS);
  const { proc, port } = launch({ port: 9421 });
  try {
    const cdp = await newPage(port, BASE_URL);
    await sleep(600);
    const freshProfile = await cdp.eval(`localStorage.removeItem('tf_jwt_token'); location.reload(); true`);
    await sleep(800);
    // 生产模式忽略 ?demo= 演示快捷登录参数（不得自动登录/展示演示账号入口）
    await hardNavigate(cdp, BASE_URL + '/?demo=admin&next=/capacity/ledger');
    await sleep(900);
    const demoIgnored = await cdp.eval(`({ hasLogin: !!document.querySelector('.login-page'), token: localStorage.getItem('tf_jwt_token'), demoBtns: document.querySelectorAll('.demo-account-btn').length })`);
    assert('NONDEMO-0-demo-param-ignored', demoIgnored.hasLogin && !demoIgnored.token && demoIgnored.demoBtns === 0, JSON.stringify(demoIgnored));
    await hardNavigate(cdp, BASE_URL + '/');
    await sleep(800);
    // 登录表单
    await cdp.fill('input[type="password"]', PASSWORD);
    await cdp.click('button[type="submit"]');
    await sleep(1200);
    await waitAppReady(cdp);
    await sleep(700);
    const info = await pageInfo(cdp);
    const nav = await snapshotNav(cdp);
    const body = info.bodyText;
    assert('NONDEMO-1-login-home', info.pathname === '/system/factory' && info.textLen > 60,
      `登录后 path=${info.pathname} crumb=${info.crumb} textLen=${info.textLen}`);
    assert('NONDEMO-2-no-demo-chrome', !body.includes('切换演示身份') && !body.includes('运营视角') && !body.includes('重置数据') && !body.includes('流程演示'),
      '无演示切换/重置/流程演示文案');
    assert('NONDEMO-3-system-group', nav.groups.length >= 1 && nav.groups.some(g => g.group === '系统管理') && nav.groups.find(g => g.group === '系统管理').items.some(i => i.label === '组织与权限') && !nav.groups.some(g => g.items.some(i => /流程演示|闭环/.test(i.label))),
      '分组=' + JSON.stringify(nav.groups.map(g => g.group)) + ' items=' + JSON.stringify(nav.groups.flatMap(g => g.items.map(i => i.label))));
    await screenshotJpeg(cdp, join(SHOTS, 'non-demo-admin-home.jpg'), 72);
    // 非演示环境：不渲染帮助/流程演示入口；搜索、通知、个人中心保留
    const topbar = await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('header button, .top button')];
      return {
        hasHelp: btns.some(x => /帮助/.test((x.title || '') + ' ' + (x.getAttribute('aria-label') || ''))),
        hasFlowText: /流程演示/.test(document.body.innerText),
        hasSearch: btns.some(x => /搜索/.test((x.title || '') + ' ' + (x.getAttribute('aria-label') || ''))),
        hasNotify: btns.some(x => /通知/.test((x.title || '') + ' ' + (x.getAttribute('aria-label') || ''))),
        hasProfile: !!document.querySelector('.profile-btn'),
      };
    })()`);
    assert('NONDEMO-4-no-help-flow', !topbar.hasHelp && !topbar.hasFlowText && !topbar.hasProfile === false && topbar.hasSearch && topbar.hasNotify,
      '非演示顶栏: ' + JSON.stringify(topbar));
    await screenshotJpeg(cdp, join(SHOTS, 'non-demo-admin-home.jpg'), 72);
    // 旧流程路由 /ops-flow 不可访问
    await clearDiagnostics(cdp);
    await clearDiagnostics(cdp); await hardNavigate(cdp, BASE_URL + '/ops-flow');
    await waitAppReady(cdp); await sleep(500);
    const flowInfo = await pageInfo(cdp);
    const denied = flowInfo.mainText.includes('当前权限无法访问') || flowInfo.errAlerts.some(a => a.includes('当前权限无法访问')) || flowInfo.textLen < 80;
    assert('NONDEMO-5-ops-flow-denied', denied, `path=${flowInfo.pathname} text=${flowInfo.mainText.slice(0, 80)}`);
    const flowChrome = await cdp.eval(`(() => { const tabs=[...document.querySelectorAll('.entry-tabs [role="tab"], .tabs [role="tab"]')].map(x=>(x.textContent||'').trim()); const back=[...document.querySelectorAll('button,a')].some(x=>/返回经营总览/.test(x.textContent||'')); return { tabs, back }; })()`);
    assert('NONDEMO-7-no-flow-chrome', !flowChrome.back && !flowChrome.tabs.some(t => t.includes('流程演示')), '非演示流程路由不渲染流程演示标签栏/按钮: ' + JSON.stringify(flowChrome));
    await screenshotJpeg(cdp, join(SHOTS, 'non-demo-ops-flow-denied.jpg'), 72);
    // 刷新后仍停留在系统管理首页/路由
    await hardNavigate(cdp, BASE_URL + '/system/members');
    await waitAppReady(cdp); await sleep(500);
    const m1 = await pageInfo(cdp);
    await hardNavigate(cdp, BASE_URL + '/system/members'); await waitAppReady(cdp); await sleep(500);
    const m2 = await pageInfo(cdp);
    assert('NONDEMO-6-deeplink-reload', m1.pathname === '/system/members' && m2.pathname === '/system/members' && m2.textLen > 60,
      `direct=${m1.pathname} reload=${m2.pathname} crumb=${m2.crumb}`);
    cdp.ws.close();
  } finally { proc.kill(); }
  const summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length };
  const fs = await import('node:fs');
  fs.writeFileSync(OUT, JSON.stringify({ base: BASE_URL, assertions: A, summary }, null, 2));
  console.log('NON-DEMO SUMMARY', JSON.stringify(summary));
  process.exit(summary.failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });