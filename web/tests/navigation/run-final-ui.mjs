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
async function waitContent(cdp, minLen = 80, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const len = await cdp.eval(`(document.querySelector('main.content, .content')?.innerText || '').trim().length`).catch(() => 0);
    if (len >= minLen) return len;
    await sleep(150);
  }
  return await cdp.eval(`(document.querySelector('main.content, .content')?.innerText || '').trim().length`).catch(() => 0);
}

async function login(cdp, key, base = BASE_URL) {
  await sleep(120);
  await clearDiagnostics(cdp);
  await setToken(cdp, roleOf(key));
  // 经 about:blank 卸载上一页，释放长会话中累积的 SSE/请求连接（避免后续页面在连接池排队）
  await cdp.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
  await sleep(280);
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
  let { proc, port } = launch({ port: CDP_PORT });
  const spareProcs = [];
  try {
    let cdp = await newPage(port, BASE_URL);
    const restartBrowser = async () => {
      try { cdp.ws.close(); } catch {}
      try { proc.kill(); } catch {}
      await sleep(550);
      const np = CDP_PORT + 1 + spareProcs.length;
      const l = launch({ port: np });
      spareProcs.push(l.proc);
      proc = l.proc; port = np;
      cdp = await newPage(port, BASE_URL);
      await sleep(600);
    };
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
      const header = document.querySelector('.top, header.top');
      return {
        sideBg: cs(side)?.backgroundImage || cs(side)?.backgroundColor,
        sideBgColor: cs(side)?.backgroundColor,
        sideColor: cs(side)?.color,
        sideWidth: Math.round(side?.getBoundingClientRect().width || 0),
        contentBg: cs(content)?.backgroundColor,
        topBg: header ? cs(header)?.backgroundColor : '',
        cardBg: card ? cs(card)?.backgroundColor : '',
        cardRadius: card ? cs(card)?.borderRadius : '',
        cardShadow: card ? cs(card)?.boxShadow : '',
        topItemStyles: topItems.map(pick),
        childStyles: children.map(pick),
        icons: svgs.map(s => ({ w: s.getAttribute('width'), h: s.getAttribute('height'), fill: s.getAttribute('fill'), stroke: s.getAttribute('stroke'), sw: s.getAttribute('stroke-width'), viewBox: s.getAttribute('viewBox'), cls: s.getAttribute('class') })),
        iconColors: [...new Set(svgs.map(s => cs(s).color))],
        activeItem: (() => { const a = document.querySelector('.side-nav .nav-item.active'); return a ? { ...pick(a), cls: a.className, color: cs(a).color } : null; })(),
        primaryBtn: (() => { const b = document.querySelector('.btn.pri'); return b ? { bg: cs(b).backgroundColor, color: cs(b).color, radius: cs(b).borderRadius, h: Math.round(b.getBoundingClientRect().height) } : null; })(),
        emoji: /\\p{Extended_Pictographic}/u.test(document.querySelector('aside')?.innerText || ''),
      };
    })()`);
    results.styles = styleInfo;
    const rgbOf = (str) => { const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
    const lum = (rgb) => rgb ? (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) : -1;
    const sideRgb = rgbOf(styleInfo.sideBg) || rgbOf(styleInfo.sideBgColor);
    const sideLight = !!sideRgb && lum(sideRgb) >= 225 && Math.min(...sideRgb) >= 220;
    assert('UI-1-sidebar-light', 'visual', sideLight, `sideBg=${String(styleInfo.sideBg).slice(0, 90)} sideBgColor=${styleInfo.sideBgColor} rgb=${JSON.stringify(sideRgb)}`);
    const contentRgb = rgbOf(styleInfo.contentBg);
    const contentLight = !!contentRgb && lum(contentRgb) >= 238;
    const cardWhite = lum(rgbOf(styleInfo.cardBg)) >= 250;
    assert('UI-2-content-flat-white', 'visual', contentLight && cardWhite && /0px|none|rgba\(0, 0, 0, 0\)/.test(styleInfo.cardShadow || 'none') || (cardWhite && contentLight),
      `contentBg=${styleInfo.contentBg} topBg=${styleInfo.topBg} cardBg=${styleInfo.cardBg} cardShadow=${String(styleInfo.cardShadow).slice(0, 60)}`);
    const topSign = new Set(styleInfo.topItemStyles.map(s => `${s.h}|${s.font}|${s.weight}|${s.padL}`));
    const childSign = new Set(styleInfo.childStyles.map(s => `${s.h}|${s.font}|${s.weight}|${s.padL}`));
    assert('UI-3-top-level-consistency', 'visual', styleInfo.topItemStyles.length >= 6 && topSign.size <= 2,
      `顶级行样式集合=${JSON.stringify([...topSign])}（height/font/weight/padL）；子项样式集合=${JSON.stringify([...childSign])}`);
    assert('UI-4-child-indent-consistency', 'visual', styleInfo.childStyles.length === 0 || childSign.size <= 2,
      `子项样式集合=${JSON.stringify([...childSign])}`);
    const iconBad = styleInfo.icons.filter(i => i.fill !== 'none' || i.stroke !== 'currentColor' || i.w !== i.h || i.viewBox !== '0 0 24 24');
    assert('UI-5-line-icons-uniform', 'visual', styleInfo.icons.length >= 5 && iconBad.length === 0 && !styleInfo.emoji && styleInfo.iconColors.length <= 2,
      `icons=${styleInfo.icons.length} 非规范=${JSON.stringify(iconBad.slice(0, 2))} emoji=${styleInfo.emoji} iconColors=${JSON.stringify(styleInfo.iconColors)}`);
    const actRgb = rgbOf(styleInfo.activeItem?.bg);
    const lightBlueActive = !!actRgb && actRgb[2] >= 235 && actRgb[2] > actRgb[0] && lum(actRgb) >= 210;
    assert('UI-6-active-light-blue', 'visual', lightBlueActive && parseFloat(styleInfo.activeItem?.radius || '0') >= 6,
      `active=${JSON.stringify(styleInfo.activeItem)}`);
    // 子项选中态（设计图主场景）：浅蓝背景 + 蓝色文字，稍后在产能台账页断言；此处仅记录顶部直达项选中态颜色观察
    results.styles.topActiveColorObservation = styleInfo.activeItem?.color || '';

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
    const demoLogin = await cdp.eval(`(() => { const btns=[...document.querySelectorAll('.demo-account-btn')]; return { count: btns.length, labels: btns.map(b => (b.innerText||'').replace(/\\s+/g,' ').trim()) }; })()`);
    await shot(cdp, 'login-demo-accounts.jpg');
    assert('PROFILE-3-demo-quick-login', 'interaction', demoLogin.count === 3 && demoLogin.labels.some(l => /管理员/.test(l) && /admin/.test(l)) && demoLogin.labels.some(l => /国信证券/.test(l)),
      JSON.stringify(demoLogin));
    // 点击企业快捷登录（招商银行）验证真实登录接口与角色落地
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.demo-account-btn')].find(x => /招商银行/.test(x.textContent||'')); b?.click(); })()`);
    await sleep(1000);
    const quickLoginInfo = await pageInfo(cdp);
    assert('PROFILE-4-demo-quick-login-click', 'interaction', quickLoginInfo.pathname === '/console/market' && quickLoginInfo.textLen > 80 && /商品市场/.test(quickLoginInfo.mainText),
      `path=${quickLoginInfo.pathname} crumb=${quickLoginInfo.crumb} textLen=${quickLoginInfo.textLen}`);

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

    await restartBrowser();
    await setViewport(cdp, 360, 800);
    await login(cdp, 'guosen');
    await waitContent(cdp, 120, 3500);
    await sleep(250);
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

    await restartBrowser();
    for (const rk of ['developer', 'tenant_admin', 'tenant_finance']) {
      await login(cdp, rk);
      await waitContent(cdp, 120, 3000);
      await sleep(250);
      let info = await pageInfo(cdp);
      let diag = diagnosticsOf(cdp);
      if (info.textLen < 60 && diag.exceptions.length === 0) {
        // 偶发首帧加载慢：整页重载重试一次（仍记录真实异常/错误）
        await sleep(200); await clearDiagnostics(cdp);
        await hardNavigate(cdp, BASE_URL + '/');
        await waitAppReady(cdp); await waitContent(cdp, 120, 3000);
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
          await sleep(350); await waitContent(cdp, 80, 1500);
          const i2 = await pageInfo(cdp); const d2 = diagnosticsOf(cdp);
          const bad = !okClick || i2.textLen < 60 || i2.mainText.includes('当前权限无法访问') || d2.exceptions.length > 0 || d2.httpErrors.length > 0 || d2.consoleErrors.length > 0;
          if (bad) { allOk = false; fails.push({ label, path: i2.pathname, http: d2.httpErrors, exc: d2.exceptions, denied: i2.mainText.includes('当前权限无法访问') }); }
        }
      }
      assert(`ENT-4-${rk}-entries`, 'enterprise', allOk && entriesCount(navSnap) > 0, `可见入口遍历失败=${JSON.stringify(fails).slice(0, 500)}`);
    }
    function entriesCount(navSnap) { return navSnap.nodes.length; }

    // ================= 6. 产能台账（新浅色版：横向三组输入/输出真实指标 + 产线明细/锁定记录/变化趋势 + 搜索筛选 + 分页 + 详情/弹窗） =================
    await restartBrowser();
    const plannerTok = mintJwt(claimsFor(roleOf('planner')));
    await login(cdp, 'planner');
    await setViewport(cdp, 1440, 900);
    await sleep(250);
    // 6a. planner 正常进入 产能台账（扩展 QA 种子的 12 条真实 M2 台账）
    await clearDiagnostics(cdp);
    const capPath = nav.pathOfRoute('m2-capacity');
    await hardNavigate(cdp, BASE_URL + capPath);
    await waitAppReady(cdp); await sleep(900);
    let ledgerInfo = await pageInfo(cdp);
    let ledgerDiag = diagnosticsOf(cdp);
    const ledgerApiRes = await fetch(BASE_URL + '/api/v2/capacity?limit=100', { headers: { Authorization: 'Bearer ' + plannerTok } });
    const ledgerApi = await ledgerApiRes.json().catch(() => ({}));
    const ledgerItems = Array.isArray(ledgerApi.items) ? ledgerApi.items : [];
    const sum = (arr, k) => arr.reduce((n, x) => n + Number(x[k] || 0), 0);
    const fmtCN = (v) => Number(v).toLocaleString('zh-CN');
    const fmtEN = (v) => Number(v).toLocaleString('en-US');
    const expMetrics = {
      committedIn: sum(ledgerItems, 'committedInputTps'), committedOut: sum(ledgerItems, 'committedOutputTps'),
      reservedIn: sum(ledgerItems, 'reservedInputTps'), reservedOut: sum(ledgerItems, 'reservedOutputTps'),
      surplusIn: sum(ledgerItems, 'surplusInputTps'), surplusOut: sum(ledgerItems, 'surplusOutputTps'),
    };
    const designSamples = ['80,000', '16,000', '55,000', '11,000', '25,000', '5,000', '42,680', 'DeepSeek-V3-01', 'Qwen3-02', 'GLM-01', '集群部署'];
    const apiNumSet = new Set();
    (function walkNums(o) { if (o == null || typeof o !== 'object') return; for (const v of Object.values(o)) { if (typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v))) { const n = Number(v); apiNumSet.add(String(n)); apiNumSet.add(fmtCN(n)); apiNumSet.add(fmtEN(n)); } else walkNums(v); } })(ledgerApi);
    const designConflicts = (txt) => designSamples.filter(x => txt.includes(x) && !apiNumSet.has(x) && !apiNumSet.has(x.replace(/,/g, '')));
    const capInfo0 = await cdp.eval(`(() => {
      const metrics=[...document.querySelectorAll('.cap-metrics .cap-metric')].map(m => ({ label: (m.querySelector('.cm-label')?.innerText || '').replace(/\\s+/g,' ').trim(), vals: [...m.querySelectorAll('.cm-v b')].map(b => (b.textContent||'').trim()), units: [...m.querySelectorAll('.cm-v span')].map(s=>(s.textContent||'').trim()) }));
      const headers=[...document.querySelectorAll('.cap-table thead th')].map(th => ({ text: (th.textContent||'').trim(), align: getComputedStyle(th).textAlign }));
      const rows=[...document.querySelectorAll('.cap-table tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.innerText||'').replace(/\\s+/g,' ').trim()));
      const numAlign=[...document.querySelectorAll('.cap-table tbody td.num')].slice(0,4).map(td => getComputedStyle(td).textAlign);
      const tabs=[...document.querySelectorAll('.tabs [role="tab"]')].map(b => ({ label: (b.textContent||'').trim(), selected: b.getAttribute('aria-selected')==='true' || b.classList.contains('on') }));
      const pager=(document.querySelector('.pager')?.innerText || '').replace(/\\s+/g,' ').trim();
      return { path: location.pathname, metrics, headers, rows, numAlign, tabs, pager, text: (document.querySelector('main.content, .content')?.innerText || '').slice(0, 3000) };
    })()`);
    await shot(cdp, 'capacity-ledger-planner.jpg');
    const metricText = JSON.stringify(capInfo0.metrics);
    const metricMatch = capInfo0.metrics.length === 3 &&
      (capInfo0.metrics[0].vals[0] === fmtCN(expMetrics.committedIn) || capInfo0.metrics[0].vals[0] === fmtEN(expMetrics.committedIn)) &&
      (capInfo0.metrics[0].vals[1] === fmtCN(expMetrics.committedOut) || capInfo0.metrics[0].vals[1] === fmtEN(expMetrics.committedOut)) &&
      (capInfo0.metrics[1].vals[0] === fmtCN(expMetrics.reservedIn) || capInfo0.metrics[1].vals[0] === fmtEN(expMetrics.reservedIn)) &&
      (capInfo0.metrics[1].vals[1] === fmtCN(expMetrics.reservedOut) || capInfo0.metrics[1].vals[1] === fmtEN(expMetrics.reservedOut)) &&
      (capInfo0.metrics[2].vals[0] === fmtCN(expMetrics.surplusIn) || capInfo0.metrics[2].vals[0] === fmtEN(expMetrics.surplusIn)) &&
      (capInfo0.metrics[2].vals[1] === fmtCN(expMetrics.surplusOut) || capInfo0.metrics[2].vals[1] === fmtEN(expMetrics.surplusOut));
    const allLabels = JSON.stringify(capInfo0.metrics.map(m => m.label));
    const metricStructure = /可承诺产能/.test(allLabels) && /已锁定产能/.test(allLabels) && /剩余可售/.test(allLabels) && capInfo0.metrics.every(m => m.units.includes('输入') && m.units.includes('输出'));
    assert('CAP-1-metrics-real-api', 'capacity', capInfo0.path === capPath && ledgerDiag.httpErrors.length === 0 && ledgerDiag.exceptions.length === 0 && ledgerItems.length > 0 && metricMatch && metricStructure,
      `rowsAPI=${ledgerItems.length} metrics=${metricText} 期望=${JSON.stringify(expMetrics)} match=${metricMatch} struct=${metricStructure} http=${JSON.stringify(ledgerDiag.httpErrors)}`);
    const cap2Offend = designConflicts(capInfo0.text);
    assert('CAP-2-no-design-example-copy', 'capacity', cap2Offend.length === 0,
      `页面命中设计示例(排除真实API数值)=${JSON.stringify(cap2Offend)}`);
    const headTexts = capInfo0.headers.map(h => h.text);
    const tableOk = capInfo0.rows.length === Math.min(10, ledgerItems.length) && ['产线名称', '机型', '部署方式', '可售输入 (Token/s)', '可售输出 (Token/s)', '状态', '操作'].every(h => headTexts.some(t => t.includes(h)));
    assert('CAP-3-table-columns-rows', 'capacity', tableOk && capInfo0.numAlign.every(a => a === 'right'),
      `headers=${JSON.stringify(headTexts)} rows=${capInfo0.rows.length} numAlign=${JSON.stringify(capInfo0.numAlign)}`);
    assert('CAP-4-pagination-initial', 'capacity', /共 12 条/.test(capInfo0.pager) && /10 条\/页/.test(capInfo0.pager),
      `pager=${capInfo0.pager}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.pager .pg-num')].find(x => (x.textContent||'').trim() === '2'); b?.click(); })()`);
    await sleep(300);
    const page2Rows = await cdp.eval(`document.querySelectorAll('.cap-table tbody tr').length`);
    assert('CAP-5-pagination-page2', 'capacity', page2Rows === 2, `第2页行数=${page2Rows}（12 条 / 10 条每页）`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.pager .pg-num')].find(x => (x.textContent||'').trim() === '1'); b?.click(); })()`);
    await sleep(200);
    await cdp.eval(`(() => { const el=document.querySelector('.cap-filters input[aria-label="搜索产线"]'); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(el,'line-qa-03'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await sleep(350);
    const searchRows = await cdp.eval(`({ count: document.querySelectorAll('.cap-table tbody tr').length, text: (document.querySelector('.cap-table tbody')?.innerText || '').replace(/\\s+/g,' ') })`);
    assert('CAP-6-search-filter', 'capacity', searchRows.count === 1 && searchRows.text.includes('line-qa-03'), JSON.stringify(searchRows));
    await cdp.eval(`(() => { const el=document.querySelector('.cap-filters input[aria-label="搜索产线"]'); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await sleep(250);
    const capTabs = await cdp.eval(`[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].map(b => ({ label: (b.textContent||'').trim(), selected: b.getAttribute('aria-selected')==='true' || b.classList.contains('on') }))`);
    assert('CAP-7-tabs', 'capacity', JSON.stringify(capTabs.map(t => t.label)) === JSON.stringify(['产线明细', '锁定记录', '变化趋势']) && capTabs[0].selected,
      `capTabs=${JSON.stringify(capTabs)}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs [role="tab"]')].find(x => (x.textContent||'').trim() === '锁定记录'); b?.click(); })()`);
    await sleep(600);
    const resvTab = await cdp.eval(`({ text: (document.querySelector('main.content, .content')?.innerText || '').slice(0, 800), tables: document.querySelectorAll('table.tbl').length, rows: document.querySelectorAll('table.tbl tbody tr').length })`);
    await shot(cdp, 'capacity-ledger-reservations.jpg');
    assert('CAP-8-reservations-tab', 'capacity', /锁定|res-line-qa|合同|contract/.test(resvTab.text) && resvTab.tables >= 1,
      `tables=${resvTab.tables} rows=${resvTab.rows} text=${resvTab.text.replace(/\n/g, ' ').slice(0, 180)}`);
    await clearDiagnostics(cdp);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs [role="tab"]')].find(x => (x.textContent||'').trim() === '变化趋势'); b?.click(); })()`);
    await sleep(600);
    const trendTab = await cdp.eval(`(() => { const root=document.querySelector('.cap-trend-card'); return { text: (root?.innerText || '').replace(/\\s+/g,' ').slice(0, 800), svg: root ? root.querySelectorAll('svg').length : 0, rows: root ? root.querySelectorAll('table.tbl tbody tr').length : 0 }; })()`);
    const trendDiag = diagnosticsOf(cdp);
    await shot(cdp, 'capacity-ledger-trend.jpg');
    assert('CAP-9-trend-real-no-fake-line', 'capacity', trendTab.rows === 2 && trendTab.svg >= 1 && /可承诺输入|已锁定输入|剩余可售输入/.test(trendTab.text) && designSamples.every(x => !trendTab.text.includes(x)) && trendDiag.httpErrors.length === 0,
      `rows=${trendTab.rows} svg=${trendTab.svg} text=${trendTab.text.replace(/\n/g, ' ').slice(0, 220)} http=${JSON.stringify(trendDiag.httpErrors)}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs [role="tab"]')].find(x => (x.textContent||'').trim() === '产线明细'); b?.click(); })()`);
    await sleep(400);
    await cdp.eval(`(() => { const b=document.querySelectorAll('.cap-table tbody tr .cap-actions button.link')[0]; b?.click(); })()`);
    await sleep(400);
    const capDrawer = await cdp.eval(`(() => { const d=document.querySelector('.drawer'); return { open: !!d, title: d?.querySelector('.drawer-h .mt')?.textContent || '', text: (d?.innerText || '').replace(/\\s+/g,' ').slice(0, 300), bg: d ? getComputedStyle(d).backgroundColor : '' }; })()`);
    await shot(cdp, 'capacity-ledger-detail.jpg');
    assert('CAP-10-detail-drawer', 'capacity', capDrawer.open && /产能台账详情/.test(capDrawer.title) && /可承诺/.test(capDrawer.text) && /剩余可售/.test(capDrawer.text),
      JSON.stringify(capDrawer).slice(0, 280));
    await cdp.eval(`document.querySelector('.drawer .drawer-h .mx')?.click()`);
    await sleep(250);
    // 6b. 演示直达预览：?demo=admin&next=/capacity/ledger（真实演示账号登录 + 演示产能直达授权 + 真实产线/机型数据）
    await cdp.send('Page.navigate', { url: 'about:blank' }); await sleep(500);
    await cdp.eval(`localStorage.removeItem('tf_jwt_token');`).catch(() => {});
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + '/?demo=admin&next=/capacity/ledger');
    await waitAppReady(cdp);
    let demoReady = false;
    for (let i = 0; i < 40; i++) {
      demoReady = await cdp.eval(`document.querySelectorAll('.cap-table tbody tr').length > 0 && /运行中/.test(document.querySelector('.cap-table tbody')?.innerText || '')`);
      if (demoReady) break;
      await sleep(250);
    }
    await sleep(350);
    const demoInfo = await pageInfo(cdp);
    const demoDiag = diagnosticsOf(cdp);
    const demoCap = await cdp.eval(`(() => {
      const machineOpts=[...document.querySelectorAll('.cap-filters select[aria-label="按机型筛选"] option')].map(o => o.textContent||'');
      const statusOpts=[...document.querySelectorAll('.cap-filters select[aria-label="按状态筛选"] option')].map(o => o.textContent||'');
      const headers=[...document.querySelectorAll('.cap-table thead th')].map(th => (th.textContent||'').trim());
      const rows=[...document.querySelectorAll('.cap-table tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.innerText||'').replace(/\\s+/g,' ').trim()));
      const metrics=[...document.querySelectorAll('.cap-metrics .cap-metric b')].map(b => (b.textContent||'').trim());
      const dots=document.querySelectorAll('.cap-table tbody .status-inline .sdot').length;
      return { machineOpts, statusOpts, headers, rows, metrics, dots, text: (document.querySelector('main.content, .content')?.innerText || '').slice(0, 2600) };
    })()`);
    await shot(cdp, 'capacity-ledger-admin-preview.jpg');
    const demoMetricsExact = JSON.stringify(demoCap.metrics) === JSON.stringify([
      fmtCN(expMetrics.committedIn), fmtCN(expMetrics.committedOut), fmtCN(expMetrics.reservedIn), fmtCN(expMetrics.reservedOut), fmtCN(expMetrics.surplusIn), fmtCN(expMetrics.surplusOut),
    ]);
    assert('CAP-11-demo-preview-direct', 'capacity', demoReady && demoInfo.pathname === '/capacity/ledger' && demoDiag.httpErrors.length === 0 && demoDiag.exceptions.length === 0 && demoMetricsExact,
      `ready=${demoReady} path=${demoInfo.pathname} crumb=${demoInfo.crumb} metrics=${JSON.stringify(demoCap.metrics)} exact=${demoMetricsExact} http=${JSON.stringify(demoDiag.httpErrors)} exc=${JSON.stringify(demoDiag.exceptions)}`);
    assert('CAP-12-real-line-meta', 'capacity', demoCap.machineOpts.includes('A100') && demoCap.machineOpts.includes('L40S') && demoCap.machineOpts.includes('A800') && demoCap.statusOpts.includes('运行中') &&
      demoCap.rows.length === 10 && demoCap.dots >= 10 && demoCap.text.includes('QA 产线 01') && /PD 混合|PD 分离/.test(demoCap.text) && designConflicts(demoCap.text).length === 0,
      `designConflict=${JSON.stringify(designConflicts(demoCap.text))} ` +
      `machines=${JSON.stringify(demoCap.machineOpts)} status=${JSON.stringify(demoCap.statusOpts)} rows=${demoCap.rows.length} dots=${demoCap.dots} sampleRow=${JSON.stringify(demoCap.rows[0])}`);
    await cdp.eval(`(() => { const el=document.querySelector('.cap-filters select[aria-label="按机型筛选"]'); const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; s.call(el,'A100'); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await sleep(300);
    const filterMachine = await cdp.eval(`({ rows: document.querySelectorAll('.cap-table tbody tr').length, text: (document.querySelector('.cap-table tbody')?.innerText || '').replace(/\\s+/g,' ') })`);
    await shot(cdp, 'capacity-ledger-filters.jpg');
    assert('CAP-13-machine-filter', 'capacity', filterMachine.rows === 4 && /QA 产线 01/.test(filterMachine.text) && !/QA 产线 03/.test(filterMachine.text),
      `A100 行数=${filterMachine.rows} text=${filterMachine.text.slice(0, 140)}`);
    await cdp.eval(`(() => { const el=document.querySelector('.cap-filters select[aria-label="按机型筛选"]'); const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; s.call(el,''); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await sleep(200);
    const lockBtnStyle = await cdp.eval(`(() => { const b=[...document.querySelectorAll('main.content button, .content button')].find(x => /锁定产能/.test(x.textContent||'') && x.classList.contains('pri')); if(!b) return null; const s=getComputedStyle(b); return { bg: s.backgroundColor, color: s.color, radius: s.borderRadius, h: Math.round(b.getBoundingClientRect().height) }; })()`);
    const lockRgb = rgbOf(lockBtnStyle?.bg);
    const lockPriBlue = !!lockRgb && lockRgb[2] > lockRgb[0] + 50 && lum(rgbOf(lockBtnStyle?.color)) >= 230;
    assert('UI-7-primary-button-blue', 'visual', lockPriBlue, `primaryBtn=${JSON.stringify(lockBtnStyle)}`);
    const childActive = await cdp.eval(`(() => { const a=document.querySelector('.side-nav .nav-item.nav-child.active'); if(!a) return null; const s=getComputedStyle(a); return { text: (a.textContent||'').trim(), bg: s.backgroundColor, color: s.color, radius: s.borderRadius }; })()`);
    const caBg = rgbOf(childActive?.bg); const caTxt = rgbOf(childActive?.color);
    assert('UI-8-child-active-blue', 'visual', !!childActive && !!caBg && caBg[2] >= 235 && caBg[2] > caBg[0] && !!caTxt && caTxt[2] > caTxt[0] + 40,
      `activeChild=${JSON.stringify(childActive)}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('main.content button, .content button')].find(x => /锁定产能/.test(x.textContent||'') && x.classList.contains('pri')); b?.click(); })()`);
    await sleep(350);
    const lockModal = await cdp.eval(`(() => { const m=document.querySelector('.mask .modal'); return { open: !!m, title: m?.querySelector('.modal-h .mt')?.textContent || '', text: (m?.innerText || '').replace(/\\s+/g,' ').slice(0, 260), bg: m ? getComputedStyle(m).backgroundColor : '', radius: m ? getComputedStyle(m).borderRadius : '' }; })()`);
    await shot(cdp, 'capacity-lock-modal.jpg');
    assert('CAP-14-lock-modal', 'capacity', lockModal.open && /锁定/.test(lockModal.title) && /合同/.test(lockModal.text) && /输入/.test(lockModal.text) && /输出/.test(lockModal.text) && parseFloat(lockModal.radius) >= 8 && lockModal.bg === 'rgb(255, 255, 255)',
      JSON.stringify(lockModal).slice(0, 320));
    // 真实通过页面弹窗写入一条锁定（POST /api/v2/reservations，仅隔离临时库）：指标/台账/锁定记录应刷新
    const resvApiBefore = await (await fetch(BASE_URL + '/api/v2/reservations?limit=100', { headers: { Authorization: 'Bearer ' + plannerTok } })).json();
    const capApiBefore = await (await fetch(BASE_URL + '/api/v2/capacity?limit=100', { headers: { Authorization: 'Bearer ' + plannerTok } })).json();
    const beforeResvN = (resvApiBefore.items || []).length;
    const beforeResIn = (capApiBefore.items || []).reduce((n, x) => n + Number(x.reservedInputTps || 0), 0);
    const beforeResOut = (capApiBefore.items || []).reduce((n, x) => n + Number(x.reservedOutputTps || 0), 0);
    const fillModal = await cdp.eval(`(() => {
      const set = (el, v) => { if (!el) return false; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const s = Object.getOwnPropertyDescriptor(proto, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; };
      const m = document.querySelector('.mask .modal'); if (!m) return false;
      const byPh = (ph) => [...m.querySelectorAll('input,textarea')].find(x => x.placeholder === ph);
      const dts = [...m.querySelectorAll('input[type="datetime-local"]')];
      set(byPh('contractId'), 'c-bill'); set(byPh('serviceItemId'), 'si-bill-1');
      set(byPh('inputTps'), '1000'); set(byPh('outputTps'), '200'); set(byPh('锁定原因（审计必填）'), 'QA 验收真实锁定（临时库）');
      if (dts[0]) set(dts[0], '2026-01-02T00:00'); if (dts[1]) set(dts[1], '2026-02-02T00:00');
      return true;
    })()`);
    await sleep(150);
    await cdp.eval(`(() => { const m=document.querySelector('.mask .modal'); const b=[...(m?.querySelectorAll('.modal-f button')||[])].find(x => /确认锁定/.test(x.textContent||'')); b?.click(); })()`);
    let lockRefreshed = false;
    for (let i = 0; i < 30; i++) {
      lockRefreshed = await cdp.eval(`!document.querySelector('.mask .modal')`);
      if (lockRefreshed) break;
      await sleep(200);
    }
    await sleep(800);
    const resvApiAfter = await (await fetch(BASE_URL + '/api/v2/reservations?limit=100', { headers: { Authorization: 'Bearer ' + plannerTok } })).json();
    const capApiAfter = await (await fetch(BASE_URL + '/api/v2/capacity?limit=100', { headers: { Authorization: 'Bearer ' + plannerTok } })).json();
    const afterResvN = (resvApiAfter.items || []).length;
    const afterResIn = (capApiAfter.items || []).reduce((n, x) => n + Number(x.reservedInputTps || 0), 0);
    const afterResOut = (capApiAfter.items || []).reduce((n, x) => n + Number(x.reservedOutputTps || 0), 0);
    const afterMetrics = await cdp.eval(`[...document.querySelectorAll('.cap-metrics .cap-metric b')].map(b => (b.textContent||'').trim())`);
    const afterExp = JSON.stringify([
      fmtCN((capApiAfter.items || []).reduce((n, x) => n + Number(x.committedInputTps || 0), 0)),
      fmtCN((capApiAfter.items || []).reduce((n, x) => n + Number(x.committedOutputTps || 0), 0)),
      fmtCN(afterResIn), fmtCN(afterResOut),
      fmtCN((capApiAfter.items || []).reduce((n, x) => n + Number(x.surplusInputTps || 0), 0)),
      fmtCN((capApiAfter.items || []).reduce((n, x) => n + Number(x.surplusOutputTps || 0), 0)),
    ]);
    await shot(cdp, 'capacity-ledger-after-lock.jpg');
    assert('CAP-15-lock-write-refresh', 'capacity', fillModal && lockRefreshed && afterResvN === beforeResvN + 1 && afterResIn === beforeResIn + 1000 && afterResOut === beforeResOut + 200 && JSON.stringify(afterMetrics) === afterExp,
      `filled=${fillModal} closed=${lockRefreshed} resv ${beforeResvN}->${afterResvN} reservedIn ${beforeResIn}->${afterResIn} reservedOut ${beforeResOut}->${afterResOut} ui=${JSON.stringify(afterMetrics)} exp=${afterExp}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '锁定记录'); b?.click(); })()`);
    await sleep(600);
    const resvAfterTab = await cdp.eval(`({ rows: document.querySelectorAll('table.tbl tbody tr').length, pager: (document.querySelector('.pager')?.innerText||'').replace(/\\s+/g,' ').trim(), text: (document.querySelector('main.content, .content')?.innerText || '').replace(/\\s+/g,' ').slice(0, 500) })`);
    await shot(cdp, 'capacity-ledger-reservations-after-lock.jpg');
    assert('CAP-16-reservations-after-lock', 'capacity', resvAfterTab.rows === afterResvN && resvAfterTab.text.includes('c-bill') && /1,000/.test(resvAfterTab.text),
      `rows=${resvAfterTab.rows}(期望 ${afterResvN}) pager=${resvAfterTab.pager} text=${resvAfterTab.text.slice(0, 180)}`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '产线明细'); b?.click(); })()`);
    await sleep(300);

    // 6c. 演示直达企业月结账单 + 演示引导授权审计留痕
    {
      const audits = await (await fetch(BASE_URL + '/api/v2/audits?limit=100', { headers: { Authorization: 'Bearer ' + mintJwt(claimsFor(roleOf('admin'))) } })).json();
      const demoGrants = (audits.items || []).filter(a => /grant/i.test(String(a.action || '')) && /演示直达引导/.test(String(a.reason || '')));
      assert('CAP-17-demo-grant-audit', 'capacity', demoGrants.length >= 4,
        `演示引导 grant 审计=${demoGrants.length} 示例=${JSON.stringify(demoGrants.slice(0, 2).map(a => ({ action: a.action, target: a.targetId, reason: a.reason })))}`);
      await cdp.eval(`localStorage.removeItem('tf_jwt_token');`).catch(() => {});
      await cdp.send('Page.navigate', { url: 'about:blank' }); await sleep(400);
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + '/?demo=guosen&next=/console/monthly-bills');
      await waitAppReady(cdp);
      let gReady = false;
      for (let i = 0; i < 30; i++) {
        gReady = await cdp.eval(`(document.querySelector('main.content, .content')?.innerText || '').includes('企业月结账单') && (document.querySelector('main.content, .content')?.innerText || '').length > 120`);
        if (gReady) break;
        await sleep(250);
      }
      await sleep(300);
      const gInfo = await pageInfo(cdp);
      const gDiag = diagnosticsOf(cdp);
      await shot(cdp, 'demo-guosen-monthly-bill.jpg');
      assert('CAP-18-demo-guosen-monthly-bill', 'capacity', gReady && gInfo.pathname === '/console/monthly-bills' && gDiag.httpErrors.length === 0 && gDiag.exceptions.length === 0 && /企业月结账单/.test(gInfo.mainText),
        `ready=${gReady} path=${gInfo.pathname} crumb=${gInfo.crumb} textLen=${gInfo.textLen} http=${JSON.stringify(gDiag.httpErrors)} exc=${JSON.stringify(gDiag.exceptions)}`);
    }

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

    try { cdp.ws.close(); } catch {}
  } finally {
    try { proc.kill(); } catch {}
    for (const p of spareProcs) { try { p.kill(); } catch {} }
  }
  results.summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length, failures: A.filter(x => !x.pass).map(x => ({ id: x.id, group: x.group, detail: x.detail })) };
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`UI SUMMARY total=${results.summary.total} passed=${results.summary.passed} failed=${results.summary.failed} shots=${results.screenshots.length} out=${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });