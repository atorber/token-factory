// gg P01 生产总览评审修复验证与截图（真实 headless Chrome）
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18395';
const OUT = join(process.cwd(), 'qa/v4/gg');
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 260) : ''}`);
};

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width <= 450 });
  await sleep(300);
}

async function shot(cdp, file, width, height, fullPage = true) {
  await setViewport(cdp, width, height);
  await sleep(250);
  const res = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage, fromSurface: true });
  writeFileSync(join(OUT, file), Buffer.from(res.data, 'base64'));
}

const port = Number(process.env.QA_PORT || 9449);
const browser = launch({ port });
let cdp;

try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try {
      cdp = await newTab(port);
    } catch {
      await sleep(300);
    }
  }
  if (!cdp) throw new Error('CDP 启动失败');

  // 1) ops 08:00 基线 @ 1440×900
  await setViewport(cdp, 1440, 900);
  await cdp.navigate(`${BASE}/overview`);
  await sleep(900);
  await cdp.eval('window.__v4.setRole("admin"); window.__v4.switchScenario("ops"); window.__v4.resetScenario("ops");');
  await sleep(600);

  const info08 = await cdp.eval(`(() => {
    const s = window.__v4.getState();
    const sum = window.__v4.selectors.overviewSummary(s, 'today');
    const text = document.body.innerText;
    const headerH = document.querySelector('.v4-topbar')?.getBoundingClientRect().height || 0;
    const plEl = document.querySelector('[data-testid="overview-product-lines"]');
    const rowEl = document.querySelector('[data-testid="product-row-PL01"]');
    const bannerEl = document.querySelector('[data-testid="overview-risk-banner"]');
    const bannerTxt = bannerEl?.innerText || '';
    const covTxt = document.querySelector('[data-testid="overview-coverage-note"]')?.innerText || '';
    const costNumTxt = document.querySelector('[data-testid="metric-cost"] .v4-ov-metric-num')?.innerText || '';
    const costTxt = document.querySelector('[data-testid="metric-cost"]')?.innerText || '';
    const unitTxt = document.querySelector('[data-testid="metric-unit-cost"]')?.innerText || '';
    const tokTxt = document.querySelector('[data-testid="metric-tokens"]')?.innerText || '';
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      headerH,
      sumProcessed: sum.processed,
      sumProdCost: sum.productionCost,
      sumTotalCost: sum.totalCost,
      sumProdUnit: sum.productionUnitCost,
      sumTotalUnit: sum.totalUnitCost,
      covTxt,
      tokTxt,
      costNumTxt,
      costTxt,
      unitTxt,
      bannerTxt,
      hasNoSeparateCharts: !document.querySelector('[data-testid="overview-util-panel"]') && !document.querySelector('[data-testid="overview-volume-panel"]'),
      plRowBottom: rowEl?.getBoundingClientRect().bottom || 9999,
      bannerBottom: bannerEl?.getBoundingClientRect().bottom || 9999,
      plTop: plEl?.getBoundingClientRect().top || 9999,
      hasDemandCustOnly: bannerTxt.includes('未满足需求客户（1）：青禾智能') && !bannerTxt.includes('星河云科技'),
      hasTodo1Cust: (document.querySelector('[data-testid="overview-tasks"]')?.innerText || '').includes('1 客户'),
      hasNoCostPerHourAsMain: costNumTxt.trim() === '¥2,080' && !costNumTxt.includes('/'),
      hasRateSeparate: costTxt.includes('费率') && costTxt.includes('¥260/时'),
      plRowCost: rowEl?.innerText || '',
    };
  })()`);

  check('1440×900 顶栏单行且无横向溢出', !info08.overflow && info08.headerH <= 64, `scrollW=${info08.scrollW} headerH=${info08.headerH}`);
  check('首屏层级恢复：移除两张独立大图', info08.hasNoSeparateCharts);
  check('1440×900 首屏可见产品线表行与缺口条', info08.plRowBottom <= 900 && info08.bannerBottom <= 900, `plTop=${Math.round(info08.plTop)} rowBottom=${Math.round(info08.plRowBottom)} bannerBottom=${Math.round(info08.bannerBottom)}`);
  check('08:00 趋势只含 8 个已实现桶（00–01…07–08），不含 08–09', info08.covTxt.includes('8/8 小时'), info08.covTxt);
  check('08:00 周期指标与 Mock 0aa21b7 严格一致（8亿 / ¥2,080 / ¥2.60 / 综合 ¥3.10 + 费率 ¥260/时另标）',
    info08.tokTxt.includes('8.00 亿') && info08.hasNoCostPerHourAsMain && info08.hasRateSeparate && info08.unitTxt.includes('¥2.60') && info08.unitTxt.includes('¥3.10'),
    JSON.stringify({ sum: info08.sumProcessed, tok: info08.tokTxt, cost: info08.costTxt, unit: info08.unitTxt }));
  check('08:00 需求缺口条仅列 1 位未满足需求客户（青禾智能），与待办一致', info08.hasDemandCustOnly && info08.hasTodo1Cust, info08.bannerTxt);

  // 首屏截图（精确 1440×900 视口）+ 全页截图
  await shot(cdp, 'overview-ops-fold-1440.png', 1440, 900, false);
  await shot(cdp, 'overview-ops-1440.png', 1440, 900, true);

  // 2) 生产趋势内 4 个 tab 切换（输入 / 输出 / 利用率 / 处理量）
  await cdp.click('[data-testid="trend-tab-out"]');
  await sleep(180);
  const tabOut = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("输出")');
  await cdp.click('[data-testid="trend-tab-util"]');
  await sleep(180);
  const tabUtil = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("输入利用率") && !!document.querySelector("[data-testid=util-dim-out]")');
  await cdp.click('[data-testid="util-dim-out"]');
  await sleep(180);
  const tabUtilOut = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("输出利用率")');
  await cdp.click('[data-testid="trend-tab-volume"]');
  await sleep(180);
  const tabVol = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("缓存命中输入")');
  check('趋势面板内 4 tab 切换（输入/输出/利用率[含输入输出]/处理量）', tabOut && tabUtil && tabUtilOut && tabVol);
  await shot(cdp, 'overview-ops-volume-1440.png', 1440, 900, false);

  await cdp.click('[data-testid="trend-tab-in"]');
  await sleep(180);

  // 悬停 tooltip
  const box = await cdp.eval(`(() => { const r = document.querySelector('[data-testid="overview-trend-chart"]').getBoundingClientRect(); return { x: r.left + r.width * 0.65, y: r.top + r.height * 0.5 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(200);
  check('趋势图悬停显示采样区间 Tooltip', await cdp.eval('!!document.querySelector("[data-testid=overview-trend-chart] .v4-chart-tip")'));

  // 3) 1280 宽检查
  await setViewport(cdp, 1280, 800);
  await sleep(250);
  const w1280 = await cdp.eval(`({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, headerH: document.querySelector('.v4-topbar')?.getBoundingClientRect().height || 0 })`);
  check('1280 宽无横向溢出', !w1280.overflow, JSON.stringify(w1280));
  await shot(cdp, 'overview-ops-1280.png', 1280, 800, true);

  // 4) 近 7 日切换
  await setViewport(cdp, 1440, 900);
  await cdp.click('[data-testid="period-last7"]');
  await sleep(300);
  const p7 = await cdp.eval(`(() => {
    const t = document.querySelector('[data-testid="overview-trend-panel"]')?.innerText || '';
    const cost = document.querySelector('[data-testid="metric-cost"]')?.innerText || '';
    return { ok: t.includes('日均') && !cost.includes('费率'), t, cost };
  })()`);
  check('近 7 日周期切换不混入当前小时费率', p7.ok, p7.cost);
  await shot(cdp, 'overview-ops-7d-1440.png', 1440, 900, true);
  await cdp.click('[data-testid="period-today"]');
  await sleep(200);

  // 5) 06 主线联动：扩产 L02 + 复验 + 确认 C02 + 推进 09:00 + 注入 L02 故障
  await cdp.eval(`(() => {
    window.__v4.resetScenario('ops');
    window.__v4.actions.expandLine('L02');
    window.__v4.actions.validateLine('L02');
    window.__v4.actions.evaluateDemand('D-C02');
    window.__v4.actions.confirmDemand('D-C02');
    window.__v4.advanceClock('09:00');
  })()`);
  await sleep(450);

  const info09 = await cdp.eval(`(() => {
    const s = window.__v4.getState();
    const sum = window.__v4.selectors.overviewSummary(s, 'today');
    return {
      covTxt: document.querySelector('[data-testid="overview-coverage-note"]')?.innerText || '',
      tokTxt: document.querySelector('[data-testid="metric-tokens"]')?.innerText || '',
      costNumTxt: document.querySelector('[data-testid="metric-cost"] .v4-ov-metric-num')?.innerText || '',
      costTxt: document.querySelector('[data-testid="metric-cost"]')?.innerText || '',
      unitTxt: document.querySelector('[data-testid="metric-unit-cost"]')?.innerText || '',
      sumProcessed: sum.processed,
      sumProdCost: sum.productionCost,
      sumTotalCost: sum.totalCost,
      chProdCost: sum.currentHour.productionCost,
      chIdleCost: sum.currentHour.idleCost,
    };
  })()`);
  check('09:00 趋势纳入第 9 个桶（08–09）', info09.covTxt.includes('9/9 小时'), info09.covTxt);
  check('09:00 周期累计与小时费率正确分离（9亿 / ¥2,390 / 总租 ¥2,790 / 费率 ¥310/时）',
    info09.tokTxt.includes('9.00 亿') && info09.costNumTxt.trim() === '¥2,390' && info09.costTxt.includes('¥2,790') && info09.costTxt.includes('费率 ¥310/时'),
    JSON.stringify(info09));

  await cdp.click('[data-testid="inject-fault"]');
  await sleep(450);
  const faultInfo = await cdp.eval(`(() => {
    const capTxt = (document.querySelector('[data-testid="metric-capacity"]')?.innerText || '').replace(/\\s+/g, '');
    const bannerTxt = document.querySelector('[data-testid="overview-risk-banner"]')?.innerText || '';
    const tasksTxt = document.querySelector('[data-testid="overview-tasks"]')?.innerText || '';
    const donutTxt = document.querySelector('[data-testid="overview-donut"]')?.innerText || '';
    return {
      cap10: capTxt.includes('10/2万Token/s'),
      gap100: bannerTxt.includes('100,000 / 20,000'),
      cust2: bannerTxt.includes('已保障客户（2）') && bannerTxt.includes('星河云科技') && bannerTxt.includes('青禾智能'),
      todo2: tasksTxt.includes('2 客户'),
      donutFault: donutTxt.includes('24 卡'),
      bannerTxt,
    };
  })()`);
  check('L02 故障后保障缺口列 2 位已保障客户（与待办一致）', faultInfo.cap10 && faultInfo.gap100 && faultInfo.cust2 && faultInfo.todo2 && faultInfo.donutFault, JSON.stringify(faultInfo));
  await shot(cdp, 'overview-ops-fault-1440.png', 1440, 900, true);

  // 6) fresh 空厂
  await cdp.click('[data-testid="scenario-fresh"]');
  await sleep(400);
  check('fresh 空厂显示 9 步投建指引', await cdp.eval('!!document.querySelector("[data-testid=overview-fresh]") && document.querySelectorAll("[data-testid^=fresh-step-]").length === 9'));
  await shot(cdp, 'overview-fresh-1440.png', 1440, 900, true);

  // 7) 390 窄屏
  await cdp.click('[data-testid="scenario-ops"]');
  await sleep(300);
  await cdp.eval('window.__v4.resetScenario("ops")');
  await sleep(350);
  await setViewport(cdp, 390, 844);
  await sleep(300);
  const w390 = await cdp.eval('({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })');
  check('390 窄屏无横向溢出', !w390.overflow, JSON.stringify(w390));
  await shot(cdp, 'overview-ops-390.png', 390, 844, true);

  // 8) 路由下钻
  await setViewport(cdp, 1440, 900);
  await cdp.click('[data-testid="gpu-model-H800"]');
  await sleep(220);
  const gpuUrl = await cdp.eval('location.pathname + location.search');
  await cdp.navigate(`${BASE}/overview`);
  await sleep(250);
  await cdp.click('[data-testid="product-row-PL01"]');
  await sleep(220);
  const plUrl = await cdp.eval('location.pathname + location.search');
  await cdp.navigate(`${BASE}/overview`);
  await sleep(250);
  await cdp.click('[data-testid="risk-ledger-link"]');
  await sleep(220);
  const ledgerUrl = await cdp.eval('location.pathname + location.search');
  check('下钻路由约定（机型/产品线/台账时间窗）生效', gpuUrl === '/compute/pool?model=H800' && plUrl === '/production/products?line=PL01' && ledgerUrl.startsWith('/production/ledger?productLine=PL01&from='), JSON.stringify({ gpuUrl, plUrl, ledgerUrl }));

  // 9) 自检与无错误
  const sc = await cdp.eval('window.__v4SelfCheck()');
  check('__v4SelfCheck() 通过', sc && sc.failed === 0, `${sc?.passed}/${sc?.total}`);
  const errs = cdp.console.filter((c) => c.type === 'error');
  check('无 console error 与 /api 请求', errs.length === 0 && cdp.network.length === 0 && cdp.logs.length === 0, JSON.stringify({ errs, net: cdp.network, logs: cdp.logs }));
} catch (e) {
  check('脚本异常', false, e instanceof Error ? e.stack || e.message : String(e));
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { browser.proc.kill('SIGKILL'); } catch {}
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\nGG_VERIFY passed=${passed} failed=${failed} total=${results.length}`);
process.exit(failed > 0 ? 1 : 0);
