// 导航整改 QA 浏览器辅助库：真实 headless Chrome/CDP，复用 web/tests/browser/cdp.mjs 驱动。
// 只读操作（导航点击/读取/截图），不写入生产数据。
import { launch, CDP, sleep, BASE } from '../browser/cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mintJwt, claimsFor } from './roles.mjs';

export { launch, CDP, sleep, BASE };

export async function newPage(port, base = BASE) {
  let list = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) { list = await r.json(); break; }
    } catch {}
    await sleep(250);
  }
  if (!list) throw new Error('CDP target not reachable: ' + port);
  const tab = list.find((x) => x.type === 'page');
  const cdp = new CDP(tab);
  cdp.exceptions = [];
  const prevOnMessage = cdp.ws.onmessage;
  cdp.ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        const ex = msg.params?.exceptionDetails;
        const desc = ex?.exception?.description || ex?.text || 'uncaught exception';
        cdp.exceptions.push(String(desc).split('\n').slice(0, 2).join(' '));
      }
    } catch {}
    if (prevOnMessage) prevOnMessage(ev);
  };
  await cdp.enable();
  await cdp.navigate(base + '/');
  await sleep(700);
  return cdp;
}

export async function setToken(cdp, role) {
  const token = mintJwt(claimsFor(role));
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(token)});`);
}

export async function hardNavigate(cdp, url) {
  // Page.navigate 是异步提交；用旧文档 marker 判断新文档已加载，避免读回上一页 DOM/网络事件。
  const mark = '__tfnav_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  try { await cdp.eval(`window[${JSON.stringify(mark)}] = 1`); } catch {}
  await cdp.send('Page.navigate', { url });
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try {
      const ok = await cdp.eval(`typeof window[${JSON.stringify(mark)}] === 'undefined' && document.readyState === 'complete' && !!document.body`);
      if (ok) return true;
    } catch {}
    await sleep(100);
  }
  return false;
}

export async function loginAs(cdp, role, base = BASE) {
  await setToken(cdp, role);
  await hardNavigate(cdp, base + '/');
  await waitAppReady(cdp);
}

export async function waitAppReady(cdp, timeout = 9000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const ready = await cdp.eval(`(() => {
      const side = document.querySelector('aside.side, aside, .side-nav');
      const main = document.querySelector('main, .content');
      if (!side || !main || !document.body.innerText.trim()) return false;
      const txt = document.body.innerText;
      if (/正在连接平台服务|正在连接 Token 工厂/.test(txt)) return false;
      if (/正在读取权限|正在加载当前身份/.test(txt)) return false;
      const navReady = !!document.querySelector('.side-nav .nav-group') || !!document.querySelector('.nav-empty');
      return navReady;
    })()`).catch(() => false);
    if (ready) return true;
    await sleep(150);
  }
  return false;
}

export async function clearDiagnostics(cdp) {
  cdp.console.length = 0;
  cdp.logs.length = 0;
  cdp.network.length = 0;
  if (cdp.exceptions) cdp.exceptions.length = 0;
}

export function diagnosticsOf(cdp) {
  const consoleErrors = cdp.console.filter((c) => c.type === 'error').map((c) => c.args);
  const exceptions = (cdp.exceptions || []).slice();
  // Chrome Log.entryAdded 会把被 fetch 吞掉的 4xx（如 SSE 403 重连）也记为 network 日志；
  // 网络状态由 Network 域单独采集，这里只保留应用级日志错误。
  const logErrors = cdp.logs.filter((l) => !/^network:/.test(l)).slice();
  const allHttp = cdp.network.filter((n) => n.status >= 400);
  // SSE 长连接按角色授权可能返回 403 且由应用静默重连；不视为页面故障，单列。
  const streamErrors = allHttp.filter((n) => n.url.includes('/api/v1/stream')).map((n) => `${n.status} ${n.url}`);
  const httpErrors = allHttp.filter((n) => !n.url.includes('/api/v1/stream')).map((n) => `${n.status} ${n.url}`);
  return { consoleErrors, exceptions, logErrors, httpErrors, streamErrors };
}

// 从 DOM 抽取侧边导航结构：区分多入口分组节点与单项提升的顶层直达项，保留渲染顺序。
export async function snapshotNav(cdp) {
  return cdp.eval(`(() => {
    const side = document.querySelector('.side-nav, aside nav, aside');
    if (!side) return { nodes: [], groups: [], directItems: [], raw: '' };
    const itemInfo = (b) => {
      const cs = getComputedStyle(b);
      const iconEl = b.querySelector('.ic, .nav-ico, .nav-icon, svg');
      const iconText = (b.querySelector('.ic, .nav-ico, .nav-icon')?.textContent || '').trim();
      const svg = b.querySelector('svg');
      return {
        label: (b.querySelector('.tx')?.textContent || b.textContent || '').trim(),
        title: (b.title || '').trim(),
        badge: (b.querySelector('.bd, .badge')?.textContent || '').trim(),
        active: b.classList.contains('active') || b.getAttribute('aria-current') === 'page',
        visible: !(b.hidden || cs.display === 'none' || cs.visibility === 'hidden' || b.offsetParent === null),
        hasSvg: !!svg,
        iconHtml: iconEl ? iconEl.outerHTML.slice(0, 220) : '',
        iconText,
        href: b.getAttribute('href') || '',
        className: b.className,
      };
    };
    const isDirectGroupEl = (el) => el.matches('.nav-group.nav-direct, .nav-direct, [data-nav-direct]');
    const isGroupEl = (el) => el.matches('.nav-group, details, section, [data-nav-group]') && !isDirectGroupEl(el);
    const isItemEl = (el) => el.matches('.nav-item, [data-nav-item]');
    const headerOf = (g) => g.querySelector('.nav-parent, .gt, .nav-group-title, .group-title, summary, [data-nav-group-header]');
    const extractGroup = (g) => {
      const h = headerOf(g);
      const headerInfo = h ? itemInfo(h) : null;
      const items = [...g.querySelectorAll('.nav-item, [data-nav-item]')].filter(el => el !== h && !el.matches('.nav-parent, .gt')).map(itemInfo).filter(x => x.label || x.title);
      const headerText = (h?.querySelector('.tx, .gt-text')?.textContent || h?.textContent || '').trim();
      const collapsed = g.classList.contains('is-collapsed') || g.classList.contains('collapsed') ||
        h?.getAttribute('aria-expanded') === 'false' || (g.tagName === 'DETAILS' && !g.open);
      return {
        type: 'group',
        group: headerText.replace(/[▾▸▼▶+\\-−\\s]+$/g, '').trim(),
        groupId: g.id || '',
        collapsed,
        expandedAttr: h?.getAttribute('aria-expanded'),
        hasArrow: !!g.querySelector('.gt-arrow, .arrow, .chevron'),
        headerIcon: headerInfo,
        items,
      };
    };
    const nodes = [];
    const classify = (el) => {
      if (isDirectGroupEl(el)) {
        const b = el.querySelector('.nav-item, [data-nav-item]');
        if (b) { const it = itemInfo(b); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it }); }
      } else if (isGroupEl(el)) nodes.push(extractGroup(el));
      else if (isItemEl(el)) { const it = itemInfo(el); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it }); }
      else {
        for (const child of [...(el.children || [])]) {
          if (isDirectGroupEl(child)) {
            const b = child.querySelector('.nav-item, [data-nav-item]');
            if (b) { const it = itemInfo(b); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it }); }
          } else if (isGroupEl(child)) nodes.push(extractGroup(child));
          else if (isItemEl(child)) { const it = itemInfo(child); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it }); }
        }
      }
    };
    for (const el of [...side.children]) classify(el);
    if (!nodes.length) {
      for (const g of [...side.querySelectorAll('.nav-group, details, section, [data-nav-group]')]) {
        if (isDirectGroupEl(g)) {
          const b = g.querySelector('.nav-item, [data-nav-item]');
          if (b) { const it = itemInfo(b); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it }); }
        } else nodes.push(extractGroup(g));
      }
      for (const b of [...side.querySelectorAll('.nav-item, [data-nav-item]')]) {
        if (!b.closest('.nav-group, details, section, [data-nav-group]')) {
          const it = itemInfo(b); if (it.label || it.title) nodes.push({ type: 'item', group: '', promoted: true, item: it });
        }
      }
    }
    const groups = nodes.filter(n => n.type === 'group').map(n => ({ group: n.group, groupId: n.groupId, collapsed: n.collapsed, expandedAttr: n.expandedAttr, hasArrow: n.hasArrow, headerIcon: n.headerIcon, items: n.items }));
    const directItems = nodes.filter(n => n.type === 'item').map(n => n.item);
    return { nodes, groups, directItems, raw: side.innerText };
  })()`);
}

export async function toggleGroup(cdp, groupName, forceCollapse = null) {
  return cdp.eval(`(() => {
    const side = document.querySelector('.side-nav, aside nav, aside');
    if (!side) return false;
    const want = ${JSON.stringify(groupName)};
    for (const g of [...side.querySelectorAll('.nav-group, details, section, [data-nav-group]')]) {
      const h = g.querySelector('.nav-parent, .gt, .nav-group-title, .group-title, summary, [data-nav-group-header]');
      const txt = (h?.querySelector('.tx, .gt-text')?.textContent || h?.textContent || '').trim().replace(/[▾▸▼▶+\\-−\\s]+$/g, '').trim();
      if (txt !== want) continue;
      const collapsed = g.classList.contains('is-collapsed') || g.classList.contains('collapsed') || h?.getAttribute('aria-expanded') === 'false';
      const desired = ${forceCollapse === null ? 'null' : forceCollapse ? 'true' : 'false'};
      if (desired !== null && collapsed === desired) return true;
      h.click();
      return true;
    }
    return false;
  })()`);
}

export async function clickEntry(cdp, label, groupName = '') {
  const step = (expand) => cdp.eval(`(() => {
    const side = document.querySelector('.side-nav, aside nav, aside');
    if (!side) return { clicked: false, expanded: false };
    const want = ${JSON.stringify(label)};
    const findItem = () => [...side.querySelectorAll('.nav-item, [data-nav-item]')].find(el => {
      const tx = (el.querySelector('.tx')?.textContent || el.textContent || '').trim();
      const title = (el.title || '').trim();
      const cs = getComputedStyle(el);
      if (el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || el.offsetParent === null) return false;
      return tx === want || title === want;
    });
    let b = findItem();
    if (!b && ${expand ? 'true' : 'false'}) {
      const gWant = ${JSON.stringify(groupName)};
      for (const g of [...side.querySelectorAll('.nav-group, details, section, [data-nav-group]')]) {
        const h = g.querySelector('.nav-parent, .gt, .nav-group-title, .group-title, summary, [data-nav-group-header]');
        const txt = (h?.querySelector('.tx, .gt-text')?.textContent || h?.textContent || '').trim().replace(/[▾▸▼▶+\\-−\\s]+$/g, '').trim();
        const collapsed = g.classList.contains('is-collapsed') || g.classList.contains('collapsed') || h?.getAttribute('aria-expanded') === 'false' || (g.tagName === 'DETAILS' && !g.open);
        if (txt === gWant && collapsed) {
          (h || g.firstElementChild)?.click();
          if (g.tagName === 'DETAILS') g.open = true;
          return { clicked: false, expanded: true };
        }
      }
    }
    if (!b) return { clicked: false, expanded: false };
    b.click();
    return { clicked: true, expanded: false };
  })()`);
  let r = await step(true);
  if (r.expanded) { await sleep(180); r = await step(false); }
  if (r.clicked) await sleep(450);
  return r.clicked;
}

export async function clickNavByLabel(cdp, label) {
  return clickEntry(cdp, label, '');
}

export async function clickTab(cdp, label) {
  const clicked = await cdp.eval(`(() => {
    const tabs = [...document.querySelectorAll('.entry-tabs [role="tab"], .tabs [role="tab"], .tabs button')];
    const b = tabs.find(x => (x.textContent || '').trim() === ${JSON.stringify(label)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (clicked) await sleep(450);
  return clicked;
}

export async function pageInfo(cdp) {
  return cdp.eval(`(() => {
    const main = document.querySelector('main, .content') || document.body;
    const crumb = document.querySelector('.crumb, .breadcrumb, [aria-label="当前位置"]');
    const head = document.querySelector('.page-head .ph-t, .page-head h1, .page-head h2, h1, .page-title');
    const errAlerts = [...document.querySelectorAll('.alert.err')].map(e => (e.innerText || '').trim()).filter(Boolean);
    const warnAlerts = [...document.querySelectorAll('.alert.warn')].map(e => (e.innerText || '').trim()).filter(Boolean);
    const tabs = [...document.querySelectorAll('.entry-tabs [role="tab"], .tabs [role="tab"]')].map(x => ({
      label: (x.textContent || '').trim(), selected: x.getAttribute('aria-selected') === 'true' || x.classList.contains('on'),
    }));
    const buttons = [...document.querySelectorAll('main button, .content button')].filter(b => {
      const cs = getComputedStyle(b); return cs.display !== 'none' && cs.visibility !== 'hidden' && b.offsetParent !== null;
    }).map(b => (b.innerText || '').trim().replace(/\\s+/g, ' ')).filter(Boolean);
    return {
      url: location.href,
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      crumb: (crumb?.innerText || '').replace(/\\s+/g, ' ').trim(),
      title: (head?.innerText || '').trim(),
      docTitle: document.title,
      textLen: (main.innerText || '').trim().length,
      mainText: (main.innerText || '').trim(),
      bodyText: (document.body.innerText || '').trim(),
      errAlerts, warnAlerts, tabs, buttons,
      activeNav: [...document.querySelectorAll('.nav-item.active, [aria-current="page"]')].map(x => (x.innerText || x.title || '').trim().replace(/\\s+/g, ' ')).filter(Boolean),
      footer: (document.querySelector('.side-foot')?.innerText || '').trim(),
    };
  })()`);
}

// 采集页面可见文本 + title/aria-label/placeholder/select option 等，用于文案审计。
export async function scanTextOf(cdp) {
  return cdp.eval(`(() => {
    const main = document.querySelector('main, .content') || document.body;
    const parts = [
      document.title,
      main.innerText || '',
      (document.querySelector('aside')?.innerText || ''),
      (document.querySelector('header, .top')?.innerText || ''),
    ];
    const attrs = [];
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
      for (const a of ['title', 'aria-label', 'placeholder']) {
        const v = el.getAttribute(a);
        if (v && v.trim()) attrs.push(v.trim());
      }
    }
    for (const opt of document.querySelectorAll('option')) if (opt.textContent?.trim()) attrs.push(opt.textContent.trim());
    return { text: parts.join('\\n'), attrs: attrs.join('\\n') };
  })()`);
}

export async function screenshotJpeg(cdp, filePath, quality = 72, clip = null) {
  const params = { format: 'jpeg', quality };
  if (clip) params.clip = { ...clip, scale: 1 };
  const r = await cdp.send('Page.captureScreenshot', params);
  writeFileSync(filePath, Buffer.from(r.data, 'base64'));
  return filePath;
}

export async function setViewport(cdp, width = 1440, height = 900) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}

export async function clearViewport(cdp) {
  await cdp.send('Emulation.clearDeviceMetricsOverride');
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

// 文案审计规则：基于产品验收要求（界面不得出现研发编号/交付批次/内部契约验收话术）。
export const COPY_RULES = [
  { id: 'milestone', re: /(?<![A-Za-z0-9-])M[0-5](?![A-Za-z0-9])/g, desc: 'M0–M5 研发编号' },
  { id: 'stage', re: /(?<![A-Za-z0-9])S0[1-8](?![0-9])/g, desc: 'S01–S08 阶段编号' },
  { id: 'batch', re: /(?:生产|经营|核算|开发|研发)批次|交付批次\s*M[0-5]|交付批次\s*·/g, desc: '开发/交付批次字样' },
  { id: 'contract', re: /(?:内部契约|契约|冻结面|冻结提交|CONTRACTS|§\s*\d|R\d\s*§|留\s*M[0-5]|后端未接线|不落库|仅用于交互演示)/gi, desc: '内部契约/验收话术' },
  { id: 'api', re: /\/api\/v[12]|\/v1\//g, desc: '接口路径暴露' },
  { id: 'action', re: /\b[a-z]+\.(?:read|write|manage|publish|submit|activate|trace|replay|allocate|close|import|export|recharge|invoke|stream)\b/g, desc: '动作编码（如 x.read）' },
  { id: 'feeLine', re: /费用行/g, desc: '应改为「费用明细」' },
  { id: 'lowHit', re: /低命中压力/g, desc: '应改为「缓存压力测试」' },
  { id: 'task', re: /(?<![A-Za-z0-9])(?:T\d{2}|P0\d|N[1-9])(?![A-Za-z0-9])/g, desc: '任务/验收编号（疑似）' },
];

export function scanCopy(text) {
  const hits = [];
  for (const rule of COPY_RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    let m;
    while ((m = re.exec(text))) {
      const start = Math.max(0, m.index - 24);
      const end = Math.min(text.length, m.index + m[0].length + 24);
      hits.push({ rule: rule.id, desc: rule.desc, match: m[0], context: text.slice(start, end).replace(/\s+/g, ' ') });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return hits;
}