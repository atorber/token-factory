// gg P01 + 公共视觉壳层定向验证与截图（真实 headless Chrome）
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18391';
const OUT = join(process.cwd(), 'qa/v4/gg');
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 400) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 220) : ''}`);
};

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width <= 450 });
  await sleep(300);
}

async function fullScreenshot(cdp, file, width, height) {
  await setViewport(cdp, width, height);
  await sleep(250);
  const res = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true });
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

  // 1) ops 08:00 基线 @ 1440
  await setViewport(cdp, 1440, 900);
  await cdp.navigate(`${BASE}/overview`);
  await sleep(900);
  await cdp.eval('window.__v4.setRole("admin"); window.__v4.switchScenario("ops"); window.__v4.resetScenario("ops");');
  await sleep(600);

  const baselineInfo = await cdp.eval(`(() => {
    const text = document.body.innerText;
    const headerH = document.querySelector('.v4-topbar')?.getBoundingClientRect().height || 0;
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      headerH,
      has40: text.includes('40') && text.includes('空闲 8 卡'),
      has18: text.includes('18') && text.includes('3.6'),
      has260: text.includes('¥260') && text.includes('¥310'),
      has260Unit: text.includes('¥2.60') && text.includes('¥3.10'),
      hasPL01: !!document.querySelector('[data-testid="product-row-PL01"]'),
      hasDonut: document.querySelector('[data-testid="overview-donut"]')?.innerText.includes('80%'),
      hasNoMockProto320: !text.includes('320 卡') && !text.includes('256 卡'),
    };
  })()`);
  check('ops 08:00 关键数值与 06 一致（40卡/空闲8/18万/3.6万/260/310/2.60/3.10）',
    baselineInfo.has40 && baselineInfo.has18 && baselineInfo.has260 && baselineInfo.has260Unit && baselineInfo.hasPL01 && baselineInfo.hasDonut && baselineInfo.hasNoMockProto320,
    JSON.stringify(baselineInfo));
  check('1440 宽无横向溢出且顶栏单行紧凑', !baselineInfo.overflow && baselineInfo.headerH <= 64, `scrollW=${baselineInfo.scrollW} innerW=${baselineInfo.innerW} headerH=${baselineInfo.headerH}`);

  await fullScreenshot(cdp, 'overview-ops-1440.png', 1440, 900);

  // 2) 1280 宽检查
  await setViewport(cdp, 1280, 800);
  await sleep(300);
  const w1280 = await cdp.eval(`({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, headerH: document.querySelector('.v4-topbar')?.getBoundingClientRect().height || 0 })`);
  check('1280 宽无横向溢出', !w1280.overflow, JSON.stringify(w1280));
  await fullScreenshot(cdp, 'overview-ops-1280.png', 1280, 800);

  // 3) 输入/输出/利用率 tab 切换 + 悬停 tooltip + 近 7 日趋势
  await setViewport(cdp, 1440, 900);
  await cdp.click('[data-testid="trend-tab-out"]');
  await sleep(200);
  const outOk = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("输出")');
  await cdp.click('[data-testid="util-tab-out"]');
  await sleep(200);
  const utilOutOk = await cdp.eval('document.querySelector("[data-testid=overview-util-panel]")?.innerText.includes("输出利用率")');
  check('趋势输入/输出与利用率输入/输出切换生效', outOk && utilOutOk);

  await cdp.click('[data-testid="period-last7"]');
  await sleep(350);
  const p7Ok = await cdp.eval('document.querySelector("[data-testid=overview-trend-panel]")?.innerText.includes("日均")');
  check('近 7 日周期切换加载共享历史日数据', p7Ok);
  await fullScreenshot(cdp, 'overview-ops-7d-1440.png', 1440, 900);

  // 悬停 trend chart
  const box = await cdp.eval(`(() => { const r = document.querySelector('[data-testid="overview-trend-chart"]').getBoundingClientRect(); return { x: r.left + r.width * 0.6, y: r.top + r.height * 0.5 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(200);
  const tipVisible = await cdp.eval('!!document.querySelector("[data-testid=overview-trend-chart] .v4-chart-tip")');
  check('趋势图悬停显示采样区间 Tooltip', tipVisible);

  // 切回今日
  await cdp.click('[data-testid="period-today"]');
  await sleep(250);

  // 4) 侧栏折叠收起 / 展开
  await cdp.click('[data-testid="sidebar-toggle"]');
  await sleep(250);
  const isMini = await cdp.eval('document.querySelector("[data-testid=v4-sidebar]")?.classList.contains("is-mini")');
  await cdp.click('[data-testid="sidebar-toggle"]');
  await sleep(250);
  const isExpanded = await cdp.eval('!document.querySelector("[data-testid=v4-sidebar]")?.classList.contains("is-mini")');
  check('侧栏收起与展开切换生效', isMini && isExpanded);

  // 5) 指标 / 机型 / 产品线 / 风险台账下钻路由 + query
  await cdp.click('[data-testid="gpu-model-H800"]');
  await sleep(250);
  const gpuUrl = await cdp.eval('location.pathname + location.search');
  check('点击 H800 机型下钻到 /compute/pool?model=H800', gpuUrl === '/compute/pool?model=H800', gpuUrl);

  await cdp.navigate(`${BASE}/overview`);
  await sleep(300);
  await cdp.click('[data-testid="product-row-PL01"]');
  await sleep(250);
  const plUrl = await cdp.eval('location.pathname + location.search');
  check('点击产品线行下钻到 /production/products?line=PL01', plUrl === '/production/products?line=PL01', plUrl);

  await cdp.navigate(`${BASE}/overview`);
  await sleep(300);
  await cdp.click('[data-testid="risk-ledger-link"]');
  await sleep(250);
  const ledgerUrl = await cdp.eval('location.pathname + location.search');
  check('点击风险横幅下钻到 /production/ledger?productLine=PL01&from=...', ledgerUrl.startsWith('/production/ledger?productLine=PL01&from='), ledgerUrl);

  // 6) 06 主线联动：L02 扩容 + 复验 + C02 确认 + 推进 09:00 + 注入 L02 故障
  await cdp.navigate(`${BASE}/overview`);
  await sleep(300);
  await cdp.eval(`(() => {
    window.__v4.resetScenario('ops');
    window.__v4.actions.expandLine('L02');
    window.__v4.actions.validateLine('L02');
    window.__v4.actions.confirmDemand('D-C02');
    window.__v4.advanceClock('09:00');
  })()`);
  await sleep(450);
  const h9 = await cdp.eval(`(() => {
    const t = document.body.innerText;
    return {
      cap22: t.includes('22') && t.includes('4.4'),
      cost310: document.querySelector('[data-testid="metric-cost"]')?.innerText.includes('¥310'),
      unitDash: document.querySelector('[data-testid="metric-unit-cost"]')?.innerText.includes('—'),
      donut100: document.querySelector('[data-testid="overview-donut"]')?.innerText.includes('100%'),
    };
  })()`);
  check('09:00 保障生效联动（22/4.4万、生产成本¥310、零处理量单位成本为空、部署率100%）', h9.cap22 && h9.cost310 && h9.unitDash && h9.donut100, JSON.stringify(h9));

  await cdp.click('[data-testid="inject-fault"]');
  await sleep(450);
  const faultCheck = await cdp.eval(`(() => {
    const t = document.body.innerText;
    const capTxt = (document.querySelector('[data-testid="metric-capacity"]')?.innerText || '').replace(/\\s+/g, '');
    return {
      cap10: capTxt.includes('10/2万Token/s'),
      hasGap100: t.includes('100,000 / 20,000'),
      statusRisk: document.querySelector('[data-testid="product-status-PL01"]')?.innerText.includes('保供风险'),
      donutFault: document.querySelector('[data-testid="overview-donut"]')?.innerText.includes('24 卡'),
      ascendDash: document.querySelector('[data-testid="gpu-model-昇腾910B"]')?.innerText.includes('—'),
    };
  })()`);
  check('L02 整线故障实时联动（10/2万、缺口100k/20k、保供风险、故障卡、昇腾利用率置空）', faultCheck.cap10 && faultCheck.hasGap100 && faultCheck.statusRisk && faultCheck.donutFault && faultCheck.ascendDash, JSON.stringify(faultCheck));
  await fullScreenshot(cdp, 'overview-ops-fault-1440.png', 1440, 900);

  // 7) fresh 从零建厂
  await cdp.click('[data-testid="scenario-fresh"]');
  await sleep(450);
  const freshOk = await cdp.eval('!!document.querySelector("[data-testid=overview-fresh]") && document.querySelectorAll("[data-testid^=fresh-step-]").length === 9');
  check('fresh 空厂显示 9 步投建指引', freshOk);
  await fullScreenshot(cdp, 'overview-fresh-1440.png', 1440, 900);

  // 切回 ops 并重置到干净基线拍 390 窄屏
  await cdp.click('[data-testid="scenario-ops"]');
  await sleep(300);
  await cdp.eval('window.__v4.resetScenario("ops")');
  await sleep(400);
  await setViewport(cdp, 390, 844);
  await sleep(350);
  const w390 = await cdp.eval('({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })');
  check('390 窄屏无横向溢出', !w390.overflow, JSON.stringify(w390));
  await fullScreenshot(cdp, 'overview-ops-390.png', 390, 844);

  // 8) 窄屏抽屉导航
  await cdp.click('[data-testid="open-sidebar"]');
  await sleep(300);
  const drawerOpen = await cdp.eval('document.querySelector("[data-testid=v4-sidebar]")?.classList.contains("is-open")');
  check('390 窄屏抽屉导航可打开', drawerOpen);

  // 9) 自检与无错误
  const selfCheck = await cdp.eval('window.__v4SelfCheck()');
  check('__v4SelfCheck() 通过', selfCheck && selfCheck.failed === 0, `${selfCheck?.passed}/${selfCheck?.total}`);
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
