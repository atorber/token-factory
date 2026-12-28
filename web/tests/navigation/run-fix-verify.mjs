// f42c315 D1–D4 定向复验 + 浅色版关键回归（只读，除临时库 UI 状态切换；不写业务数据）。
import { launch, newPage, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf, pageInfo, snapshotNav, clickEntry, screenshotJpeg, setViewport, clearViewport, ensureDir, scanCopy, sleep, BASE } from './lib.mjs';
import { ROLES, mintJwt, claimsFor } from './roles.mjs';
import { loadNavModule, REPO_DIR } from './manifest.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URL = process.env.TF_BASE || BASE;
const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-fix-results.json';
const A = [];
const assert = (id, pass, detail = '') => { A.push({ id, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`.slice(0, 460)); return !!pass; };
const shots = [];
const shot = async (cdp, name) => { await screenshotJpeg(cdp, join(SHOTS, name), 72); shots.push({ name }); };
const roleOf = (k) => ROLES.find(r => r.key === k);
const login = async (cdp, rk) => {
  await sleep(120); await clearDiagnostics(cdp);
  await setToken(cdp, roleOf(rk));
  await cdp.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
  await sleep(250);
  await hardNavigate(cdp, BASE_URL + '/'); await waitAppReady(cdp); await sleep(450);
};

async function main() {
  ensureDir(SHOTS);
  const nav = await loadNavModule();
  const { proc, port } = launch({ port: 9502 });
  const res = { base: BASE_URL, checks: A, screenshots: shots };
  try {
    const cdp = await newPage(port, BASE_URL);
    await sleep(500);

    // ============ D1: 容量管理（/capacity/snapshot）真实快照渲染 ============
    await login(cdp, 'planner');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m1-capacity'));
    await waitAppReady(cdp); await sleep(500);
    await cdp.eval(`(() => { const el=[...document.querySelectorAll('input')].find(x => x.placeholder === '产线 ID'); const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; s.call(el,'line-e2e'); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); const b=[...document.querySelectorAll('button')].find(x => (x.textContent||'').includes('读取快照')); b?.click(); })()`);
    await sleep(1000);
    const d1Diag = diagnosticsOf(cdp);
    const d1Info = await pageInfo(cdp);
    const d1Root = await cdp.eval(`document.getElementById('root')?.children.length || 0`);
    const d1Text = d1Info.mainText;
    const d1Ok = d1Root > 0 && d1Diag.exceptions.length === 0 && d1Diag.httpErrors.length === 0 && d1Diag.consoleErrors.length === 0 && d1Text.length > 120 &&
      /200,000/.test(d1Text) && /40,000/.test(d1Text) && /输入吞吐/.test(d1Text) && /输出吞吐/.test(d1Text) && /可售净额/.test(d1Text) && /PD 混合/.test(d1Text) && /无样本/.test(d1Text);
    await shot(cdp, 'fix-02-capacity-snapshot.jpg');
    assert('FIX-D1-capacity-snapshot', d1Ok,
      `root=${d1Root} exc=${JSON.stringify(d1Diag.exceptions)} http=${JSON.stringify(d1Diag.httpErrors)} 含200,000/40,000/PD混合/无样本=${/200,000/.test(d1Text)}/${/40,000/.test(d1Text)}/${/PD 混合/.test(d1Text)}/${/无样本/.test(d1Text)} text=${d1Text.replace(/\n/g, ' ').slice(0, 220)}`);
    // 模拟场景仍可切换
    await cdp.eval(`(() => { const cb=[...document.querySelectorAll('main input[type=checkbox], .content input[type=checkbox]')].find(x => /模拟/.test(x.closest('label')?.textContent || '')); cb?.click(); })()`);
    await sleep(300);
    const simInfo = await pageInfo(cdp);
    assert('FIX-D1-sim', /模拟数据/.test(simInfo.mainText) && /6,400/.test(simInfo.mainText) && /4,600/.test(simInfo.mainText),
      `模拟数据标签+数值=${/模拟数据/.test(simInfo.mainText)}/${/6,400/.test(simInfo.mainText)}`);

    // ============ D2: 选中态颜色（顶级直达 / 子项 / 父分组 / 收起态） ============
    await login(cdp, 'admin');
    await setViewport(cdp, 1440, 900); await sleep(200);
    const colorInfo = await cdp.eval(`(() => {
      const rgb = (s) => { const m = String(s||'').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? [Number(m[1]),Number(m[2]),Number(m[3])] : null; };
      const pick = (sel) => { const el=document.querySelector(sel); if(!el) return null; const s=getComputedStyle(el); const ic=el.querySelector('.ic'); return { cls: el.className, color: s.color, bg: s.backgroundColor, icColor: ic ? getComputedStyle(ic).color : null, svgColor: el.querySelector('svg') ? getComputedStyle(el.querySelector('svg')).color : null, rgb: rgb(s.color) }; };
      return { topActive: pick('.side-nav .nav-item.nav-top.active'), topDirect: document.querySelector('.side-nav .nav-direct .nav-item.active')?.className || '', brand: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() };
    })()`);
    const isBrand = (v) => !!v && !!v.rgb && v.rgb[2] > v.rgb[0] + 40 && Math.abs(v.rgb[0] - 31) < 20 && Math.abs(v.rgb[2] - 255) < 20;
    await shot(cdp, 'fix-01-overview-top-active.jpg');
    assert('FIX-D2-top-active', isBrand(colorInfo.topActive) && /nav-top active/.test(colorInfo.topActive?.cls || '') && (!colorInfo.topActive?.icColor || isBrand({ rgb: colorInfo.topActive.icColor.match(/\d+/g)?.map(Number) || null })),
      `topActive=${JSON.stringify(colorInfo.topActive)} brand=${colorInfo.brand}`);
    // 子项 active（planner 产能台账）+ 父分组 has-active
    await login(cdp, 'planner');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m2-capacity'));
    await waitAppReady(cdp); await sleep(500);
    const childColor = await cdp.eval(`(() => {
      const rgb = (s) => { const m = String(s||'').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? [Number(m[1]),Number(m[2]),Number(m[3])] : null; };
      const a=document.querySelector('.side-nav .nav-child.active'); const p=document.querySelector('.side-nav .nav-parent.has-active');
      return { child: a ? { cls:a.className, color: getComputedStyle(a).color, bg:getComputedStyle(a).backgroundColor, rgb: rgb(getComputedStyle(a).color) } : null,
        parent: p ? { cls:p.className, color: getComputedStyle(p).color, icColor: p.querySelector('.ic') ? getComputedStyle(p.querySelector('.ic')).color : null, rgb: rgb(getComputedStyle(p).color) } : null };
    })()`);
    assert('FIX-D2-child-parent-active', isBrand(childColor.child) && isBrand(childColor.parent),
      `child=${JSON.stringify(childColor.child)} parent=${JSON.stringify(childColor.parent)}`);
    // 收起态 active
    await cdp.eval(`document.querySelector('button[title="折叠侧边栏"], button[aria-label="折叠侧边栏"]')?.click()`);
    await sleep(350);
    const collapsedColor = await cdp.eval(`(() => {
      const rgb = (s) => { const m = String(s||'').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? [Number(m[1]),Number(m[2]),Number(m[3])] : null; };
      const a=document.querySelector('.side-nav .nav-item.active'); if(!a) return null; const s=getComputedStyle(a);
      return { cls:a.className, color:s.color, bg:s.backgroundColor, rgb:rgb(s.color), width: Math.round(document.querySelector('aside.side, aside').getBoundingClientRect().width) };
    })()`);
    await shot(cdp, 'fix-09-sidebar-collapsed-active.jpg');
    assert('FIX-D2-collapsed-active', isBrand(collapsedColor) && collapsedColor.width <= 80,
      `collapsed=${JSON.stringify(collapsedColor)}`);
    await cdp.eval(`document.querySelector('button[title="展开侧边栏"], button[aria-label="展开侧边栏"]')?.click()`);
    await sleep(300);
    await clearViewport(cdp);

    // ============ D3: 产能台账页面/抽屉/弹窗/tooltip 无内部技术话术 ============
    const scanPage = () => cdp.eval(`(() => { const main=document.querySelector('main.content, .content')||document.body; const attrs=[]; for(const el of document.querySelectorAll('[title],[aria-label],[placeholder]')){ for(const a of ['title','aria-label','placeholder']){ const v=el.getAttribute(a); if(v && v.trim()) attrs.push(v.trim()); } } return { main:(main.innerText||'').trim(), attrs: attrs.join('\\n') }; })()`);
    const internalRules = [
      { id: 'milestone', re: /(?<![A-Za-z0-9-])M[0-5](?![A-Za-z0-9])/g },
      { id: 'action', re: /\b[a-z]+\.(?:read|write|manage|publish|submit|activate|trace|replay|allocate|close|import|export|recharge|invoke|stream)\b/g },
      { id: 'api', re: /\/api\/v[12]|\/v1\//g },
      { id: 'contract', re: /(?:committedInputTps|committedOutputTps|reservedInputTps|reservedOutputTps|surplusInputTps|surplusOutputTps|CapacityLedger|certified|committed|reserved|surplus|口径契约)/gi },
    ];
    const hits = [];
    const scanNow = async (label) => {
      const t = await scanPage();
      for (const r of internalRules) {
        const re = new RegExp(r.re.source, r.re.flags);
        for (const src of [t.main, t.attrs]) {
          let m; while ((m = re.exec(src))) { const st = Math.max(0, m.index - 24); hits.push({ rule: r.id, match: m[0], label, context: src.slice(st, m.index + m[0].length + 24).replace(/\s+/g, ' ') }); if (!m[0].length) re.lastIndex++; }
        }
      }
      for (const c of scanCopy(t.main + '\n' + t.attrs)) hits.push({ rule: c.rule, match: c.match, label, context: c.context });
    };
    await login(cdp, 'planner');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m2-capacity'));
    await waitAppReady(cdp); await sleep(700);
    await scanNow('产线明细');
    // hover title of '-' machine via attrs already scanned; 变化趋势
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '变化趋势'); b?.click(); })()`);
    await sleep(500); await scanNow('变化趋势');
    await shot(cdp, 'fix-capacity-trend-clean.jpg');
    // 详情抽屉
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '产线明细'); b?.click(); })()`);
    await sleep(350);
    await cdp.eval(`document.querySelector('.cap-table tbody tr .cap-actions button.link')?.click()`);
    await sleep(450); await scanNow('详情抽屉');
    await shot(cdp, 'fix-03-capacity-detail-clean.jpg');
    await cdp.eval(`document.querySelector('.drawer .drawer-h .mx')?.click()`);
    await sleep(200);
    // 锁定产能弹窗
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('main.content button, .content button')].find(x => /锁定产能/.test(x.textContent||'') && x.classList.contains('pri')); b?.click(); })()`);
    await sleep(400); await scanNow('锁定弹窗');
    await shot(cdp, 'fix-04-lock-modal-clean.jpg');
    await cdp.eval(`document.querySelector('.mask .modal .modal-h .mx')?.click()`);
    await sleep(200);
    const uniqHits = [...new Map(hits.map(h => [h.rule + '|' + h.match, h])).values()];
    res.copyHits = uniqHits;
    assert('FIX-D3-capacity-copy-clean', uniqHits.length === 0,
      `产能台账页面/抽屉/弹窗/属性 内部话术命中=${uniqHits.length}（期望 0） ${JSON.stringify(uniqHits.slice(0, 6).map(h => h.label + ':' + h.match))}`);

    // ============ D4: M3 金额开关（finance 默认隐藏→勾选显示；owner 无权限；usage 无 toggle） ============
    await login(cdp, 'finance');
    const toggleCheck = async (routeId, label) => {
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute(routeId));
      await waitAppReady(cdp); await sleep(600);
      const before = await pageInfo(cdp);
      const hiddenBefore = (before.mainText.match(/已隐藏/g) || []).length;
      const cbCount = await cdp.eval(`document.querySelectorAll('main.content input[type=checkbox], .content input[type=checkbox]').length`);
      let clicked = false;
      if (cbCount > 0) {
        clicked = await cdp.eval(`(() => { const cb=document.querySelector('main.content input[type=checkbox], .content input[type=checkbox]'); if(!cb) return false; cb.click(); return true; })()`);
        await sleep(350);
      }
      const after = await pageInfo(cdp);
      const hiddenAfter = (after.mainText.match(/已隐藏/g) || []).length;
      const hasYuan = /¥/.test(after.mainText);
      data(label) ;
      return { hiddenBefore, cbCount, clicked, hiddenAfter, hasYuan, textLen: after.textLen, path: after.pathname };
      function data() {}
    };
    const d4 = {};
    d4.fees = await toggleCheck('m3-charge', 'fees');
    await shot(cdp, 'fix-06-charge-amounts.jpg');
    d4.accounts = await toggleCheck('m3-account', 'accounts');
    await shot(cdp, 'fix-05-accounts-amounts.jpg');
    d4.reconcile = await toggleCheck('m3-reconcile', 'reconcile');
    await shot(cdp, 'fix-07-reconcile-amounts.jpg');
    d4.usage = await toggleCheck('m3-usage', 'usage');
    await shot(cdp, 'fix-08-usage-no-toggle.jpg');
    res.d4 = d4;
    assert('FIX-D4-finance-account-toggle', d4.accounts.cbCount === 1 && d4.accounts.hiddenBefore > 0 && d4.accounts.clicked && d4.accounts.hiddenAfter === 0 && d4.accounts.hasYuan,
      `accounts=${JSON.stringify(d4.accounts)}`);
    assert('FIX-D4-finance-fees-toggle', d4.fees.cbCount === 1 && d4.fees.clicked && (d4.fees.hiddenBefore === 0 ? true : d4.fees.hiddenAfter === 0),
      `fees=${JSON.stringify(d4.fees)}`);
    assert('FIX-D4-finance-reconcile-toggle', d4.reconcile.cbCount === 1 && d4.reconcile.clicked && d4.reconcile.hiddenAfter === 0,
      `reconcile=${JSON.stringify(d4.reconcile)}`);
    assert('FIX-D4-usage-no-toggle', d4.usage.cbCount === 0,
      `usage(无金额字段/无 toggle)=${JSON.stringify(d4.usage)}`);
    // owner 无权限：页面直达被拒 + API 403
    await login(cdp, 'owner');
    const ownerDenied = {};
    for (const [path, api] of [['/settlement/accounts', '/api/v2/accounts'], ['/settlement/fees', '/api/v2/charges'], ['/settlement/reconciliation', '/api/v2/reconciliations']]) {
      await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + path); await waitAppReady(cdp); await sleep(350);
      const info = await pageInfo(cdp);
      const t = mintJwt(claimsFor(roleOf('owner')));
      const r = await fetch(BASE_URL + api, { headers: { Authorization: 'Bearer ' + t } });
      ownerDenied[path] = { denied: info.mainText.includes('当前权限无法访问'), status: r.status };
    }
    res.ownerDenied = ownerDenied;
    assert('FIX-D4-owner-denied', Object.values(ownerDenied).every(x => x.denied && x.status === 403), JSON.stringify(ownerDenied));

    // ============ 关键回归：7 组/单项提升/旧路由/演示直达 ============
    await login(cdp, 'admin');
    const navSnap = await snapshotNav(cdp);
    const topLabels = navSnap.nodes.map(n => n.type === 'item' ? '[直达]' + n.item.label : n.group);
    assert('REG-NAV-1', JSON.stringify(topLabels) === JSON.stringify(['[直达]经营总览', '商务管理', '算力与模型', '生产与产能', '生产调度', '财务管理', '系统管理']),
      `top=${JSON.stringify(topLabels)}`);
    await login(cdp, 'engineer');
    const engSnap = await snapshotNav(cdp);
    assert('REG-NAV-2-promoted', engSnap.nodes.length === 1 && engSnap.nodes[0].type === 'item' && engSnap.nodes[0].item.label === '配方与评测',
      JSON.stringify(engSnap.nodes.map(n => n.type === 'item' ? 'item:' + n.item.label : 'group:' + n.group)));
    await login(cdp, 'finance');
    for (const [oldId, expPath] of [['m3-charge', '/settlement/fees'], ['m2-lowhit', '/planning/cache-stress'], ['ent-market', '/console/market']]) {
      const role = oldId === 'ent-market' ? 'guosen' : oldId === 'm2-lowhit' ? 'planner' : 'finance';
      await login(cdp, role); await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + '/' + oldId); await waitAppReady(cdp); await sleep(450);
      const info = await pageInfo(cdp); const diag = diagnosticsOf(cdp);
      assert('REG-OLD-' + oldId, info.pathname === expPath && diag.httpErrors.length === 0 && info.textLen > 60, `/${oldId} → ${info.pathname} crumb=${info.crumb}`);
    }
    await shot(cdp, 'fix-10-accounts-after-regression.jpg');

    try { cdp.ws.close(); } catch {}
  } finally { try { proc.kill(); } catch {} }
  const summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length };
  res.summary = summary;
  writeFileSync(OUT, JSON.stringify(res, null, 2));
  console.log('FIX VERIFY SUMMARY', JSON.stringify(summary), 'shots', shots.length);
  process.exit(summary.failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });