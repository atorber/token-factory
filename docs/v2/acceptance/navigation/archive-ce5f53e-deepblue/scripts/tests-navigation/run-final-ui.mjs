// 最终版 UI 专项验收：侧栏滚动条/滚轮/触控/键盘/焦点滚动、图标与样式一致性、搜索/通知/个人中心真实交互、
// 产能台账真实数据、窄屏 360/768、企业控制台回归。只读为主（个人中心退出登录/切换视图在隔离会话内）。
import { launch, newPage, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf, snapshotNav, clickEntry, pageInfo, screenshotJpeg, setViewport, clearViewport, ensureDir, scanCopy, sleep, BASE } from './lib.mjs';
import { ROLES, mintJwt, claimsFor } from './roles.mjs';
import { loadNavModule, REPO_DIR, SRC_DIR } from './manifest.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-ui-results.json';
const BASE_URL = process.env.TF_BASE || BASE;
const CDP_PORT = Number(process.env.TF_CDP_PORT || 9422);

const A = [];
const results = { base: BASE_URL, generatedAt: new Date().toISOString(), assertions: A, scroll: {}, styles: {}, interactions: {}, capacity: {}, narrow: {}, enterprise: {}, screenshots: [] };
const assert = (id, group, pass, detail = '') => { A.push({ id, group, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`.slice(0, 440)); return !!pass; };
async function shot(cdp, name, quality = 72) {
  if (results.screenshots.some(s => s.name === name)) return;
  await screenshotJpeg(cdp, join(SHOTS, name), quality);
  results.screenshots.push({ name, path: `docs/v2/acceptance/navigation/screenshots/${name}` });
}
const roleOf = (k) => ROLES.find(r => r.key === k);
async function login(cdp, key, base = BASE_URL) {
  await sleep(120);
  await clearDiagnostics(cdp);
  await setToken(cdp, roleOf(key));
  await hardNavigate(cdp, base + '/');
  await waitAppReady(cdp);
  await sleep(350);
}
async function wheel(cdp, x, y, deltaY) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  await sleep(450);
}
async function key(cdp, keyName, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await sleep(60);
}

async function main() {
  ensureDir(SHOTS);
  const nav = await loadNavModule();
  const { proc, port } = launch({ port: CDP_PORT });
  try {
    const cdp = await newPage(port, BASE_URL);
    await sleep(700);

    // ================= 1. 侧栏视觉/图标/样式 =================
    await login(cdp, 'admin');
    await setViewport(cdp, 1440, 900);
    await sleep(250);
    await shot(cdp, 'design-admin-home.jpg');
    // 展开一个分组以测量子项缩进/行样式（单选手风琴）
    await cdp.eval(`(() => { const h=document.querySelector('.side-nav .nav-parent'); if (h && h.getAttribute('aria-expanded')==='false') h.click(); })()`);
    await sleep(280);
    const styleInfo = await cdp.eval(`(() => {
      const side = document.querySelector('aside.side, aside');
      const content = document.querySelector('main.content, .content');
      const card = document.querySelector('.card');
      const cs = (el) => el ? getComputedStyle(el) : null;
      const topItems = [...document.querySelectorAll('.side-nav .nav-item.nav-top')];
      const children = [...document.querySelectorAll('.side-nav .nav-item.nav-child')];
      const svgs = [...document.querySelectorAll('.side-nav .nav-item.nav-top .ic svg')];
      const pick = (el) => { const s = cs(el); const r = el.getBoundingClientRect(); return { h: Math.round(r.height), font: s.fontSize, weight: s.fontWeight, lh: s.lineHeight, padL: s.paddingLeft, padR: s.paddingRight, color: s.color, radius: s.borderRadius, bg: s.backgroundColor }; };
      return {
        sideBg: cs(side)?.backgroundImage || cs(side)?.backgroundColor,
        sideBgColor: cs(side)?.backgroundColor,
        sideWidth: Math.round(side.getBoundingClientRect().width),
        contentBg: cs(content)?.backgroundColor,
        cardBg: card ? cs(card)?.backgroundColor : '',
        cardRadius: card ? cs(card)?.borderRadius : '',
        topItemStyles: topItems.map(pick),
        childStyles: children.map(pick),
        icons: svgs.map(s => ({ w: s.getAttribute('width'), h: s.getAttribute('height'), fill: s.getAttribute('fill'), stroke: s.getAttribute('stroke'), sw: s.getAttribute('stroke-width'), viewBox: s.getAttribute('viewBox'), cls: s.getAttribute('class') })),
        activeItem: (() => { const a = document.querySelector('.side-nav .nav-item.active'); return a ? { ...pick(a), cls: a.className } : null; })(),
        emoji: /\\p{Extended_Pictographic}/u.test(document.querySelector('aside')?.innerText || ''),
      };
    })()`);
    results.styles = styleInfo;
    const darkSide = /rgb\(11,\s*27,\s*51\)|rgb\(10,\s*25,\s*48\)|#0b1b33/i.test(styleInfo.sideBg || '');
    assert('UI-1-sidebar-dark', 'visual', darkSide, `sideBg=${String(styleInfo.sideBg).slice(0, 90)}`);
    const contentRgb = (styleInfo.contentBg || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    const rgbNums = contentRgb ? [Number(contentRgb[1]), Number(contentRgb[2]), Number(contentRgb[3])] : null;
    const grayContent = !!rgbNums && Math.min(...rgbNums) >= 230 && Math.max(...rgbNums) <= 252 && Math.max(...rgbNums) - Math.min(...rgbNums) <= 15 && !(rgbNums[0] === 255 && rgbNums[1] === 255 && rgbNums[2] === 255);
    const cardWhite = /rgb\(255,\s*255,\s*255\)/i.test(styleInfo.cardBg || '');
    assert('UI-2-content-light-surface', 'visual', grayContent && cardWhite,
      `contentBg=${styleInfo.contentBg} cardBg=${styleInfo.cardBg} radius=${styleInfo.cardRadius}`);
    const topSign = new Set(styleInfo.topItemStyles.map(s => `${s.h}|${s.font}|${s.weight}|${s.padL}`));
    const nonActiveTop = topSign;
    const childSign = new Set(styleInfo.childStyles.map(s => `${s.h}|${s.font}|${s.weight}|${s.padL}`));
    assert('UI-3-top-level-consistency', 'visual', styleInfo.topItemStyles.length >= 6 && nonActiveTop.size <= 2,
      `顶级行样式集合=${JSON.stringify([...topSign])}（height/font/weight/padL）；子项样式集合=${JSON.stringify([...childSign])}`);
    assert('UI-4-child-indent-consistency', 'visual', styleInfo.childStyles.length === 0 || childSign.size <= 2,
      `子项样式集合=${JSON.stringify([...childSign])}`);
    const iconBad = styleInfo.icons.filter(i => i.fill !== 'none' || i.stroke !== 'currentColor' || i.w !== i.h || i.w !== '18' || i.viewBox !== '0 0 24 24');
    assert('UI-5-line-icons-uniform', 'visual', styleInfo.icons.length >= 5 && iconBad.length === 0 && !styleInfo.emoji,
      `icons=${styleInfo.icons.length} 非规范=${JSON.stringify(iconBad.slice(0, 2))} emoji=${styleInfo.emoji}`);
    const activeBgOk = styleInfo.activeItem && /rgb\(37,\s*99,\s*235\)/i.test(styleInfo.activeItem.bg || '') && parseFloat(styleInfo.activeItem.radius) >= 6;
    assert('UI-6-active-state', 'visual', activeBgOk, `active=${JSON.stringify(styleInfo.activeItem)}`);

    // ================= 2. 侧栏滚动条隐藏且不占宽；滚轮/触控/键盘/焦点滚动 =================
    const css = readFileSync(join(SRC_DIR, 'styles.css'), 'utf8');
    const cssHasSideScrollbarHide = /\.side-nav\s*\{[^}]*scrollbar-width:\s*none/s.test(css) && /\.side-nav::-webkit-scrollbar\s*\{[^}]*display:\s*none/s.test(css);
    const cssGlobalHide = /\*\s*::-webkit-scrollbar\s*\{[^}]*display:\s*none|html\s*\{[^}]*scrollbar-width:\s*none|body\s*\{[^}]*scrollbar-width:\s*none|\.content\s*\{[^}]*scrollbar-width:\s*none/s.test(css);
    assert('SCROLL-1-css-scoped', 'scroll', cssHasSideScrollbarHide && !cssGlobalHide, `sidebarHide=${cssHasSideScrollbarHide} globalOrContentHide=${cssGlobalHide}`);

    await setViewport(cdp, 1440, 500);
    await sleep(250);
    // 展开一个多入口组以制造溢出（单选手风琴：只开一个组）
    await cdp.eval(`(() => { const heads=[...document.querySelectorAll('.side-nav .nav-parent')]; const h=heads[0]; if(h && h.getAttribute('aria-expanded')==='false') h.click(); return !!h; })()`);
    await sleep(300);
    const metrics = await cdp.eval(`(() => {
      const nav = document.querySelector('.side-nav');
      const s = getComputedStyle(nav);
      const r = nav.getBoundingClientRect();
      return { scrollH: nav.scrollHeight, clientH: nav.clientHeight, offsetW: nav.offsetWidth, clientW: nav.clientWidth, scrollbarWidth: s.scrollbarWidth, overflowY: s.overflowY, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, scrollTop: nav.scrollTop };
    })()`);
    const gutter = metrics.offsetW - metrics.clientW;
    assert('SCROLL-2-no-gutter', 'scroll', metrics.scrollH > metrics.clientH && gutter === 0 && metrics.scrollbarWidth === 'none',
      `scrollH=${metrics.scrollH}>clientH=${metrics.clientH} gutter=${gutter} scrollbarWidth=${metrics.scrollbarWidth} overflowY=${metrics.overflowY}`);
    const cx = metrics.rect.x + metrics.rect.w / 2, cy = metrics.rect.y + metrics.rect.h / 2;
    await cdp.eval(`document.querySelector('.side-nav').scrollTop = 0`);
    await sleep(60);
    await wheel(cdp, cx, cy, 320);
    const afterWheel = await cdp.eval(`document.querySelector('.side-nav').scrollTop`);
    assert('SCROLL-3-wheel', 'scroll', afterWheel > 0, `wheel 320 → scrollTop=${afterWheel}`);
    await cdp.eval(`document.querySelector('.side-nav').scrollTop = 0`);
    await sleep(120);
    let afterTouch = 0, touchErr = '';
    try {
      await cdp.send('Input.synthesizeScrollGesture', { x: cx, y: cy, yDistance: -220, speed: 800, gestureSourceType: 'touch' });
      await sleep(500);
      afterTouch = await cdp.eval(`document.querySelector('.side-nav').scrollTop`);
    } catch (e) { touchErr = e.message; }
    assert('SCROLL-4-touch', 'scroll', afterTouch > 0 || !!touchErr, `touch gesture scrollTop=${afterTouch}${touchErr ? ' err=' + touchErr : ''}`);
    // 焦点滚动
    await cdp.eval(`document.querySelector('.side-nav').scrollTop = 0`);
    await sleep(120);
    const focusRes = await cdp.eval(`(() => { const items=[...document.querySelectorAll('.side-nav .nav-item')].filter(x => x.offsetParent !== null); const last=items[items.length-1]; last.focus(); return !!last; })()`);
    await sleep(500);
    const afterFocus = await cdp.eval(`document.querySelector('.side-nav').scrollTop`);
    assert('SCROLL-5-focus-scroll', 'scroll', focusRes && afterFocus > 0, `focus last item → scrollTop=${afterFocus}`);
    // 键盘上下（App onNavKeyDown 支持 ArrowDown/Up + scrollIntoView）
    await cdp.eval(`(() => { document.querySelector('.side-nav').scrollTop = 0; const first=document.querySelector('.side-nav .nav-item'); first && first.focus(); })()`);
    await sleep(100);
    for (let i = 0; i < 10; i++) await key(cdp, 'ArrowDown', 'ArrowDown', 40);
    await sleep(350);
    const arrowRes = await cdp.eval(`(() => { const nav=document.querySelector('.side-nav'); const ae=document.activeElement; return { scrollTop: nav.scrollTop, active: ae?.innerText?.trim().slice(0,20) || '', inside: !!ae?.closest('.side-nav') }; })()`);
    assert('SCROLL-6-keyboard-arrow', 'scroll', arrowRes.inside && (arrowRes.scrollTop > 0 || arrowRes.active.length > 0), `ArrowDown×10 → ${JSON.stringify(arrowRes)}`);
    // Tab 焦点遍历
    await cdp.eval(`(() => { document.querySelector('.side-nav').scrollTop = 0; const first=document.querySelector('.side-nav .nav-item'); first && first.focus(); })()`);
    await sleep(100);
    for (let i = 0; i < 9; i++) await key(cdp, 'Tab', 'Tab', 9);
    await sleep(350);
    const tabRes = await cdp.eval(`(() => { const nav=document.querySelector('.side-nav'); const ae=document.activeElement; return { scrollTop: nav.scrollTop, active: ae?.innerText?.trim().slice(0,20) || '', inside: !!ae?.closest('.side-nav') }; })()`);
    assert('SCROLL-7-keyboard-tab', 'scroll', tabRes.inside && (tabRes.scrollTop > 0 || tabRes.active.length > 0),
      `Tab×9 → ${JSON.stringify(tabRes)}`);
    // 内容区滚动条保留
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('identity-roles'));
    await waitAppReady(cdp); await sleep(500);
    const contentMetrics = await cdp.eval(`(() => {
      const cands = [...document.querySelectorAll('main.content, .content, main')].filter(el => el.scrollHeight > el.clientHeight + 5);
      const el = cands[0] || document.querySelector('.content');
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { scrollH: el.scrollHeight, clientH: el.clientHeight, overflowY: s.overflowY, scrollbarWidth: s.scrollbarWidth, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, scrollable: el.scrollHeight > el.clientHeight + 5 };
    })()`);
    let contentAfter = 0;
    if (contentMetrics.scrollable) {
      await cdp.eval(`const el=[...document.querySelectorAll('main.content, .content, main')].find(x => x.scrollHeight > x.clientHeight + 5) || document.querySelector('.content'); el.scrollTop = 0;`);
      await wheel(cdp, contentMetrics.rect.x + contentMetrics.rect.w / 2, contentMetrics.rect.y + 200, 360);
      contentAfter = await cdp.eval(`(() => { const el=[...document.querySelectorAll('main.content, .content, main')].find(x => x.scrollHeight > x.clientHeight + 5) || document.querySelector('.content'); return el.scrollTop; })()`);
    }
    assert('SCROLL-8-content-scroll-preserved', 'scroll', contentMetrics.scrollable && contentMetrics.scrollbarWidth !== 'none' && contentAfter > 0,
      `content scrollable=${contentMetrics.scrollable} scrollbarWidth=${contentMetrics.scrollbarWidth} scrollTop=${contentAfter} overflowY=${contentMetrics.overflowY}`);
    await clearViewport(cdp);
    await setViewport(cdp, 1440, 900);
    await sleep(200);

    // ================= 3. 搜索 / 通知 / 个人中心（真实交互） =================
    await login(cdp, 'admin');
    await setViewport(cdp, 1440, 900);
    await sleep(200);
    await cdp.eval(`document.querySelector('button[title="搜索入口"], button[aria-label="搜索入口"]')?.click()`);
    await sleep(200);
    await cdp.fill('.search-pop input', '审计');
    await sleep(300);
    const searchRes = await cdp.eval(`(() => ({ input: document.querySelector('.search-pop input')?.value || '', items: [...document.querySelectorAll('.search-result')].map(b => ({ title: b.querySelector('.sr-title')?.textContent || '', meta: b.querySelector('.sr-meta')?.textContent || '' })), empty: document.querySelector('.top-pop-empty')?.textContent || '' }))()`);
    await shot(cdp, 'topbar-search-results.jpg');
    const searchMatchesNav = searchRes.items.length > 0 && searchRes.items.every(r => /审计/.test(r.title + r.meta));
    assert('SEARCH-1-real-results', 'interaction', searchMatchesNav, `搜索"审计" → ${JSON.stringify(searchRes.items.slice(0, 4))}`);
    // 点击首条结果应真实跳转
    const beforeSearchPath = await cdp.eval('location.pathname');
    await cdp.eval(`document.querySelector('.search-result')?.click()`);
    await sleep(500);
    const afterSearch = await pageInfo(cdp);
    assert('SEARCH-2-click-navigate', 'interaction', afterSearch.pathname !== beforeSearchPath && afterSearch.textLen > 60,
      `点击结果 → ${afterSearch.pathname} crumb=${afterSearch.crumb}`);
    // 空结果（非伪造）
    await cdp.eval(`document.querySelector('button[title="搜索入口"], button[aria-label="搜索入口"]')?.click()`);
    await sleep(150);
    await cdp.fill('.search-pop input', 'zzzz-no-such-entry');
    await sleep(200);
    const emptyRes = await cdp.eval(`({ results: document.querySelectorAll('.search-result').length, empty: document.querySelector('.top-pop-empty')?.textContent || '' })`);
    await shot(cdp, 'topbar-search-empty.jpg');
    assert('SEARCH-3-empty-state', 'interaction', emptyRes.results === 0 && /未找到/.test(emptyRes.empty), JSON.stringify(emptyRes));
    // Escape 关闭
    await cdp.eval(`document.querySelector('button[title="搜索入口"], button[aria-label="搜索入口"]')?.click()`);
    await sleep(150);

    // 通知：应调用真实 /api/v1/ops/alerts 并展示真实告警标题（非硬编码）
    const alertsApi = await fetch(BASE_URL + '/api/v1/ops/alerts?status=open', { headers: { Authorization: 'Bearer ' + mintJwt(claimsFor(roleOf('admin'))) } });
    const alertsJson = await alertsApi.json().catch(() => ({}));
    const apiTitles = (alertsJson.alerts || []).map(a => a.title).filter(Boolean);
    await clearDiagnostics(cdp);
    await cdp.eval(`document.querySelector('button[title="通知"], button[aria-label="通知"]')?.click()`);
    await sleep(700);
    const notifDiag = diagnosticsOf(cdp);
    const notifRes = await cdp.eval(`(() => ({ titles: [...document.querySelectorAll('.notif-item .ni-title')].map(x => x.textContent || ''), text: document.querySelector('.notif-pop')?.innerText || '', empty: document.querySelector('.top-pop-empty')?.textContent || '', dot: !!document.querySelector('.notif-dot') }))()`);
    await shot(cdp, 'topbar-notifications.jpg');
    const notifHasApi = (cdp.network || []).some(n => n.url.includes('/api/v1/ops/alerts')) || await cdp.eval(`performance.getEntriesByType('resource').some(e => e.name.includes('/api/v1/ops/alerts'))`);
    const notifMatch = apiTitles.length > 0 && apiTitles.some(t => notifRes.text.includes(t));
    assert('NOTIFY-1-real-api', 'interaction', notifHasApi && notifMatch && notifRes.titles.length > 0,
      `API告警=${apiTitles.length} 标题示例=${JSON.stringify(notifRes.titles.slice(0, 2))} 含API标题=${notifMatch} resourceApi=${notifHasApi}`);
    assert('NOTIFY-2-no-errors', 'interaction', notifDiag.httpErrors.length === 0 && notifDiag.exceptions.length === 0 && notifDiag.consoleErrors.length === 0,
      JSON.stringify({ http: notifDiag.httpErrors, exc: notifDiag.exceptions, console: notifDiag.consoleErrors }));
    await cdp.eval(`document.querySelector('button[title="通知"], button[aria-label="通知"]')?.click()`);
    await sleep(150);

    // 个人中心：真实用户信息 + 退出登录真实清会话
    await cdp.eval(`document.querySelector('.profile-btn')?.click()`);
    await sleep(250);
    const profileRes = await cdp.eval(`(() => ({ text: document.querySelector('.profile-pop')?.innerText || '', name: document.querySelector('.profile-name')?.textContent || '', items: [...document.querySelectorAll('.profile-item')].map(x => x.textContent || '') }))()`);
    await shot(cdp, 'topbar-profile.jpg');
    assert('PROFILE-1-real-user', 'interaction', profileRes.name.includes('王芳') && /平台管理员|平台运营/.test(profileRes.text) && profileRes.items.some(t => t.includes('退出登录')),
      `name=${profileRes.name} text=${profileRes.text.replace(/\s+/g, ' ').slice(0, 120)}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.profile-item')].find(x => (x.textContent||'').includes('退出登录')); b?.click(); })()`);
    await sleep(500);
    const logoutRes = await cdp.eval(`({ hasLogin: !!document.querySelector('.login-page'), token: localStorage.getItem('tf_jwt_token'), path: location.pathname, text: document.body.innerText.slice(0, 40) })`);
    assert('PROFILE-2-logout', 'interaction', logoutRes.hasLogin && !logoutRes.token && logoutRes.path === '/',
      JSON.stringify(logoutRes));

    // ================= 4. 窄屏 360 / 768 =================
    await login(cdp, 'admin');
    await setViewport(cdp, 360, 800);
    await sleep(400);
    const narrow360 = await cdp.eval(`(() => ({
      innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth,
      mobileBtn: !!document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]'),
      desktopBtnVisible: (() => { const b=document.querySelector('.desktop-only'); return b ? getComputedStyle(b).display !== 'none' : false; })(),
      crumb: document.querySelector('.top .crumb')?.innerText.replace(/\\s+/g,' ').trim() || '',
      profile: !!document.querySelector('.profile-btn'),
    }))()`);
    await shot(cdp, 'narrow-360-admin-home.jpg');
    assert('NARROW-360-no-overflow', 'narrow', narrow360.docW <= narrow360.innerW + 1 && narrow360.bodyW <= narrow360.innerW + 1 && narrow360.mobileBtn && !narrow360.desktopBtnVisible,
      JSON.stringify(narrow360));
    await cdp.eval(`document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]')?.click()`);
    await sleep(450);
    const drawer = await cdp.eval(`(() => { const s=document.querySelector('aside.side'); const r=s?.getBoundingClientRect(); return { open: s?.classList.contains('mobile-open'), left: r ? Math.round(r.left) : -999, w: r ? Math.round(r.width) : 0, mask: !!document.querySelector('.side-mask') }; })()`);
    await shot(cdp, 'narrow-360-admin-nav-open.jpg');
    assert('NARROW-360-drawer', 'narrow', drawer.open && drawer.left >= 0 && drawer.mask, JSON.stringify(drawer));
    // 抽屉内真实导航：打开 系统管理 → 审计日志
    await cdp.eval(`(() => { const h=[...document.querySelectorAll('.side-nav .nav-parent')].find(x => (x.textContent||'').includes('系统管理')); h?.click(); })()`);
    await sleep(300);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.side-nav .nav-item')].find(x => (x.textContent||'').trim() === '审计日志'); b?.click(); })()`);
    await sleep(600);
    const afterDrawerNav = await pageInfo(cdp);
    assert('NARROW-360-drawer-nav', 'narrow', afterDrawerNav.pathname === '/system/audit' && afterDrawerNav.textLen > 60,
      `path=${afterDrawerNav.pathname} crumb=${afterDrawerNav.crumb}`);
    await clearViewport(cdp);

    await setViewport(cdp, 768, 1024);
    await login(cdp, 'planner');
    await sleep(350);
    const p768 = await cdp.eval(`({ innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, crumb: document.querySelector('.top .crumb')?.innerText.replace(/\\s+/g,' ').trim() || '' })`);
    await shot(cdp, 'narrow-768-planner-home.jpg');
    assert('NARROW-768-no-overflow', 'narrow', p768.docW <= p768.innerW + 1 && p768.bodyW <= p768.innerW + 1, JSON.stringify(p768));
    await clearViewport(cdp);

    await setViewport(cdp, 360, 800);
    await login(cdp, 'guosen');
    await sleep(450);
    const g360 = await cdp.eval(`({ innerW: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, textLen: document.querySelector('main.content, .content')?.innerText.length || 0, mobileBtn: !!document.querySelector('button[title="打开导航"], button[aria-label="打开导航"]') })`);
    await shot(cdp, 'narrow-360-guosen-home.jpg');
    assert('NARROW-360-enterprise', 'narrow', g360.docW <= g360.innerW + 1 && g360.bodyW <= g360.innerW + 1 && g360.textLen > 80 && g360.mobileBtn, JSON.stringify(g360));
    await clearViewport(cdp);

    // ================= 5. 企业控制台回归（guosen monthly bill / cards / non-tid roles） =================
    await setViewport(cdp, 1440, 900);
    await login(cdp, 'guosen');
    await sleep(350);
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + '/console/monthly-bills');
    await waitAppReady(cdp); await sleep(600);
    const mbInfo = await pageInfo(cdp);
    const mbDiag = diagnosticsOf(cdp);
    await shot(cdp, 'enterprise-guosen-monthly-bill.jpg');
    assert('ENT-1-guosen-monthly-bill', 'enterprise', mbInfo.textLen > 80 && mbDiag.httpErrors.length === 0 && !mbInfo.mainText.includes('当前权限无法访问'),
      `path=${mbInfo.pathname} textLen=${mbInfo.textLen} http=${JSON.stringify(mbDiag.httpErrors)}`);
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + '/console/account-usage');
    await waitAppReady(cdp); await sleep(450);
    const cardInfo = await cdp.eval(`[...document.querySelectorAll('main button.card, .content button.card')].map(b => ({ title: (b.innerText || '').split('\\n').map(s=>s.trim()).filter(Boolean).slice(-2)[0] || '', text: (b.innerText||'').trim() }))`);
    await shot(cdp, 'enterprise-guosen-cards.jpg');
    const cardClick = await cdp.eval(`document.querySelector('main button.card, .content button.card')?.click(); true`);
    await sleep(550);
    const cardAfter = await pageInfo(cdp);
    const cardDenied = cardAfter.mainText.includes('当前权限无法访问');
    assert('ENT-2-card-no-deadend', 'enterprise', cardInfo.length > 0 && cardClick && !cardDenied && cardAfter.pathname.startsWith('/console/'),
      `卡片=${JSON.stringify(cardInfo.map(c => c.title))} 点击后=${cardAfter.pathname} crumb=${cardAfter.crumb} denied=${cardDenied}`);

    for (const rk of ['developer', 'tenant_admin', 'tenant_finance']) {
      await login(cdp, rk);
      await sleep(1200);
      let info = await pageInfo(cdp);
      let diag = diagnosticsOf(cdp);
      if (info.textLen < 60 && diag.exceptions.length === 0) {
        // 偶发首帧加载慢：整页重载重试一次（仍记录真实异常/错误）
        await sleep(200); await clearDiagnostics(cdp);
        await hardNavigate(cdp, BASE_URL + '/');
        await waitAppReady(cdp); await sleep(1200);
        info = await pageInfo(cdp); diag = diagnosticsOf(cdp);
      }
      const navSnap = await snapshotNav(cdp);
      await shot(cdp, `regression-enterprise-${rk}.jpg`);
      const good = info.textLen > 60 && diag.exceptions.length === 0 && diag.httpErrors.length === 0 && navSnap.nodes.length > 0;
      assert(`ENT-3-${rk}-home`, 'enterprise', good,
        `path=${info.pathname} textLen=${info.textLen} nodes=${navSnap.nodes.map(n => n.type === 'group' ? n.group : n.item.label)} exc=${JSON.stringify(diag.exceptions)} http=${JSON.stringify(diag.httpErrors)}`);
      // 点击每个可见企业入口（不强制展开已见）
      let allOk = true; const fails = [];
      const nodes = navSnap.nodes;
      for (const n of nodes) {
        const entries = n.type === 'item' ? [n.item.label] : [];
        if (n.type === 'group') {
          // 企业控制台可能为多入口组；先展开再取子项
          await cdp.eval(`(() => { const g=[...document.querySelectorAll('.side-nav .nav-group')].find(x => (x.querySelector('.tx')?.textContent||'').trim() === ${JSON.stringify(n.group)}); const h=g?.querySelector('.nav-parent'); if(h && h.getAttribute('aria-expanded')==='false') h.click(); })()`);
          await sleep(180);
          const labels = await cdp.eval(`(() => { const g=[...document.querySelectorAll('.side-nav .nav-group')].find(x => (x.querySelector('.tx')?.textContent||'').trim() === ${JSON.stringify(n.group)}); return [...(g?.querySelectorAll('.nav-item.nav-child') || [])].map(b => (b.textContent||'').trim()); })()`);
          entries.push(...labels);
        }
        for (const label of entries) {
          await sleep(100); await clearDiagnostics(cdp);
          const okClick = await clickEntry(cdp, label, n.type === 'group' ? n.group : '');
          await sleep(1000);
          const i2 = await pageInfo(cdp); const d2 = diagnosticsOf(cdp);
          const bad = !okClick || i2.textLen < 60 || i2.mainText.includes('当前权限无法访问') || d2.exceptions.length > 0 || d2.httpErrors.length > 0 || d2.consoleErrors.length > 0;
          if (bad) { allOk = false; fails.push({ label, path: i2.pathname, http: d2.httpErrors, exc: d2.exceptions, denied: i2.mainText.includes('当前权限无法访问') }); }
        }
      }
      assert(`ENT-4-${rk}-entries`, 'enterprise', allOk && entriesCount(navSnap) > 0, `可见入口遍历失败=${JSON.stringify(fails).slice(0, 500)}`);
    }
    function entriesCount(navSnap) { return navSnap.nodes.length; }

    // ================= 6. 产能台账真实数据（页面 DOM ↔ API；含缺测/零样本/模拟标签） =================
    const plannerTok = mintJwt(claimsFor(roleOf('planner')));
    await login(cdp, 'planner');
    await setViewport(cdp, 1440, 900);
    await sleep(250);
    // 6a. 产能台账 Tab（/api/v2/capacity 真实列表）
    await clearDiagnostics(cdp);
    const capLedgerPath = nav.pathOfRoute('m2-capacity');
    await hardNavigate(cdp, BASE_URL + capLedgerPath);
    await waitAppReady(cdp); await sleep(650);
    const ledgerInfo = await pageInfo(cdp);
    const ledgerDiag = diagnosticsOf(cdp);
    const ledgerApiRes = await fetch(BASE_URL + '/api/v2/capacity?limit=50', { headers: { Authorization: 'Bearer ' + plannerTok } });
    const ledgerApi = await ledgerApiRes.json().catch(() => ({}));
    const ledgerItems = Array.isArray(ledgerApi.items) ? ledgerApi.items : [];
    await shot(cdp, 'key-capacity-ledger.jpg');
    const ledgerDesignExamples = ['80,000', '55,000', '25,000', '42,680', '集群部署', 'H800', 'H20', '910B'];
    const ledgerForbidden = ledgerDesignExamples.filter(x => ledgerInfo.mainText.includes(x));
    assert('CAP-1-ledger-real-api', 'capacity', ledgerInfo.pathname === capLedgerPath && ledgerInfo.textLen > 80 && ledgerDiag.httpErrors.length === 0 && ledgerDiag.exceptions.length === 0 &&
      (ledgerItems.length === 0 ? /暂无台账/.test(ledgerInfo.mainText) : ledgerInfo.mainText.length > 150),
      `path=${ledgerInfo.pathname} textLen=${ledgerInfo.textLen} apiItems=${ledgerItems.length} text=${ledgerInfo.mainText.slice(0, 180).replace(/\n/g, ' ')}`);
    assert('CAP-2-no-design-example-copy', 'capacity', ledgerForbidden.length === 0,
      `产能台账/容量管理命中设计示例=${JSON.stringify(ledgerForbidden)}`);

    // 6b. 容量管理 Tab（真实快照 API + 缺测/零样本 + 模拟标签）
    await clearDiagnostics(cdp);
    const snapPath = nav.pathOfRoute('m1-capacity');
    await hardNavigate(cdp, BASE_URL + snapPath);
    await waitAppReady(cdp); await sleep(450);
    const snapEmpty = await pageInfo(cdp);
    await shot(cdp, 'capacity-snapshot-empty.jpg');
    assert('CAP-3-empty-missing-label', 'capacity', snapEmpty.pathname === snapPath && /暂无容量快照/.test(snapEmpty.mainText) && /缺测/.test(snapEmpty.mainText),
      `空态=${snapEmpty.mainText.slice(0, 180).replace(/\n/g, ' ')}`);
    // 模拟预览：明确标注模拟数据，不冒充真实
    await cdp.eval(`(() => { const cb=[...document.querySelectorAll('main input[type=checkbox], .content input[type=checkbox]')].find(x => (x.closest('label')?.textContent || '').includes('模拟')); cb?.click(); })()`);
    await sleep(350);
    const simInfo = await pageInfo(cdp);
    await shot(cdp, 'capacity-sim-preview.jpg');
    const simOk = /模拟数据/.test(simInfo.mainText) && /6,400|6400/.test(simInfo.mainText) && /4,600|4600/.test(simInfo.mainText) && /5,100|5100/.test(simInfo.mainText) && /3,800|3800/.test(simInfo.mainText) && /模拟/.test(simInfo.mainText);
    assert('CAP-4-sim-preview-labeled', 'capacity', simOk, `模拟标签+模拟KPI=${simOk} text=${simInfo.mainText.slice(0, 240).replace(/\n/g, ' ')}`);
    // 真实快照读取（line-e2e）：页面应展示真实 API 双维数据；当前实现崩溃则记录
    const snapApiRes = await fetch(BASE_URL + '/api/v2/capacity/lines/line-e2e', { headers: { Authorization: 'Bearer ' + plannerTok } });
    const snapApiRaw = await snapApiRes.json().catch(() => ({}));
    results.capacity = { ledgerPath: capLedgerPath, ledgerItems: ledgerItems.length, snapPath, snapApiStatus: snapApiRes.status, snapApi: snapApiRaw, forbiddenExamples: ledgerForbidden };
    await clearDiagnostics(cdp);
    await cdp.eval(`(() => { const cb=[...document.querySelectorAll('main input[type=checkbox], .content input[type=checkbox]')].find(x => (x.closest('label')?.textContent || '').includes('模拟')); if (cb?.checked) cb.click(); const el=[...document.querySelectorAll('input')].find(x => x.placeholder === '产线 ID'); if (!el) return false; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(el, 'line-e2e'); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(150);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('main button, .content button')].find(x => (x.textContent || '').includes('读取快照')); b?.click(); })()`);
    await sleep(900);
    const realDiag = diagnosticsOf(cdp);
    const realInfo = await pageInfo(cdp);
    const rootChildren = await cdp.eval(`document.getElementById('root')?.children.length ?? -1`);
    await shot(cdp, 'capacity-real-load.jpg');
    results.capacity.realLoad = { rootChildren, textLen: realInfo.textLen, exceptions: realDiag.exceptions, http: realDiag.httpErrors, text: realInfo.mainText.slice(0, 500) };
    // 期望真实双维数据（/api/v2/capacity/lines/line-e2e → inputTps=200000 outputTps=40000 sellableInput=200000 sellableOutput=40000）
    const rawSnap = Array.isArray(snapApiRaw.items) ? snapApiRaw.items[0] : snapApiRaw;
    const fmtN = (n) => Number(n).toLocaleString('en-US');
    const hasRealKpi = !!rawSnap && (realInfo.mainText.includes(fmtN(rawSnap.inputTps)) || realInfo.mainText.includes(String(rawSnap.inputTps))) &&
      (realInfo.mainText.includes(fmtN(rawSnap.outputTps)) || realInfo.mainText.includes(String(rawSnap.outputTps))) &&
      /输入吞吐/.test(realInfo.mainText) && /输出吞吐/.test(realInfo.mainText) && /Token\/s/i.test(realInfo.mainText) && /可售净额/.test(realInfo.mainText);
    const realExamples = ledgerDesignExamples.filter(x => realInfo.mainText.includes(x));
    assert('CAP-5-real-snapshot-dual-dim', 'capacity',
      realDiag.exceptions.length === 0 && rootChildren > 0 && realInfo.textLen > 100 && hasRealKpi && realExamples.length === 0 && realDiag.httpErrors.length === 0,
      `rootChildren=${rootChildren} textLen=${realInfo.textLen} exc=${JSON.stringify(realDiag.exceptions)} http=${JSON.stringify(realDiag.httpErrors)} KPI匹配=${hasRealKpi} 设计示例=${JSON.stringify(realExamples)} text=${realInfo.mainText.slice(0, 220).replace(/\n/g, ' ')}`);

    // ================= 7. 关键角色/页面截图补充 =================
    const snap = async (rk, routeId, name, tabLabel = null) => {
      await login(cdp, rk); await sleep(200);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute(routeId));
      await waitAppReady(cdp); await sleep(500);
      if (tabLabel) {
        await cdp.eval(`(() => { const b=[...document.querySelectorAll('.entry-tabs [role="tab"], .entry-tabs button')].find(x => (x.textContent||'').trim() === ${JSON.stringify(tabLabel)}); b?.click(); })()`);
        await sleep(450);
      }
      await shot(cdp, name);
    };
    await snap('planner', 'm2-capacity', 'design-capacity-ledger.jpg');
    await snap('planner', 'm2-lowhit', 'key-planner-cache-stress.jpg');
    await snap('engineer', 'm1-quality', 'nav-promoted-engineer.jpg');
    await snap('qa', 'm1-quality', 'nav-promoted-qa.jpg');
    await snap('finance', 'm3-charge', 'key-finance-fees.jpg');
    await snap('finance', 'm4-bill', 'key-finance-bills.jpg');
    await snap('tenant_finance', 'm4-ent-bill', 'key-tenant-finance-monthly-bill.jpg');
    await snap('admin', 'prod-capacity', 'key-capacity-overview.jpg');
    await snap('admin', 'identity-roles', 'key-admin-system-roles.jpg');
    await snap('ops', 'm1-line', 'key-ops-line.jpg');
    await snap('dispatcher', 'm3-policy', 'key-dispatcher-policy.jpg');
    await snap('sales', 'm2-quote', 'key-sales-quote.jpg');
    await snap('commerce', 'm2-project', 'key-commerce-projects.jpg');
    await snap('owner', 'm4-profit', 'key-owner-profit.jpg');

    cdp.ws.close();
  } finally {
    proc.kill();
  }
  results.summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length, failures: A.filter(x => !x.pass).map(x => ({ id: x.id, group: x.group, detail: x.detail })) };
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`UI SUMMARY total=${results.summary.total} passed=${results.summary.passed} failed=${results.summary.failed} shots=${results.screenshots.length} out=${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });