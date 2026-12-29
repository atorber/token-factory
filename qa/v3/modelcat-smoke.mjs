// V3 模型类别（8 类 / 必填 / 范围准入 MODEL_SCOPE / 旧数据补 category）快速冒烟
// 用法：TF_BASE=http://127.0.0.1:18290 node qa/v3/modelcat-smoke.mjs
//     可选 TF_SECTIONS=1,2,... 只跑某些段落（调试用）；TF_CDP_PORT 指定 CDP 端口。
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const __dir = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.TF_BASE || 'http://127.0.0.1:18290').replace(/\/+$/, '');
process.env.TF_BASE = BASE;
const SHOT_DIR = resolve(__dir, 'screenshots-modelcat');
mkdirSync(SHOT_DIR, { recursive: true });

const { launch, newTab, sleep } = await import('../../web/tests/browser/cdp.mjs');

const ONLY = (process.env.TF_SECTIONS || '').split(',').map((x) => x.trim()).filter(Boolean);
const want = (n) => ONLY.length === 0 || ONLY.includes(String(n));

const results = [];
const shots = [];
const netAll = new Set();
const consoleErrs = [];
const pageErrs = [];
function pass(name, ok, detail = '') {
  const d = String(detail ?? '').replace(/\s+/g, ' ').slice(0, 400);
  results.push({ name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${d ? ' · ' + d : ''}`);
  return !!ok;
}
const J = (v) => JSON.stringify(v);

const cleanup = [];
process.on('uncaughtException', (e) => { console.error('UNCAUGHT', e); for (const fn of cleanup) { try { fn(); } catch {} } process.exit(2); });
process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); for (const fn of cleanup) { try { fn(); } catch {} } process.exit(2); });

const DEFAULT_PORT = Number(process.env.TF_CDP_PORT || (9700 + (process.pid % 200)));
const boot = async (opts = {}) => {
  const port = opts.port || DEFAULT_PORT;
  const profile = opts.profile || mkdtempSync(resolve(tmpdir(), 'tf-modelcat-'));
  const browser = launch({ port, profile });
  await sleep(900);
  let conn = null;
  for (let i = 0; i < 25; i++) {
    try { conn = await newTab(port); break; } catch { await sleep(300); }
  }
  if (!conn) { browser.proc.kill('SIGKILL'); throw new Error('CDP not reachable on port ' + port); }
  conn.clean = () => { try { conn.ws.close(); } catch {} try { browser.proc.kill('SIGKILL'); } catch {} };
  cleanup.push(conn.clean);
  await conn.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = []; window.addEventListener('error', e => window.__errs.push('pageerror: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + (e.reason && (e.reason.stack || e.reason.message || String(e.reason)))));`,
  });
  return conn;
};

function makeHelpers(c) {
  const ev = (expr) => c.eval(expr);
  const state = (expr) => ev(`(() => { const s = window.__v3.getState(); return ${expr}; })()`);
  const act = (name, payload) => ev(`window.__v3.actions[${J(name)}](${J(payload || {})})`);
  const has = (sel) => ev(`!!document.querySelector(${J(sel)})`);
  const text = (sel = 'body') => ev(`(document.querySelector(${J(sel)}) || document.body).innerText`);
  const click = async (sel, wait = 220) => {
    const ok = await ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) console.log(`  (click miss: ${sel})`);
    await sleep(wait);
    return ok;
  };
  const clickText = async (t, scope = 'button,a', wait = 220) => {
    const ok = await ev(`(() => { const el = [...document.querySelectorAll(${J(scope)})].find(x => (x.textContent || '').trim() === ${J(t)} || (x.textContent || '').includes(${J(t)})); if (!el) return false; el.click(); return true; })()`);
    if (!ok) console.log(`  (clickText miss: ${t})`);
    await sleep(wait);
    return ok;
  };
  const fill = async (sel, value, wait = 120) => {
    const ok = await ev(`(() => {
      const el = document.querySelector(${J(sel)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${J(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) console.log(`  (fill miss: ${sel})`);
    await sleep(wait);
    return ok;
  };
  const collectPage = async () => {
    try {
      const errs = await ev(`window.__errs || []`);
      if (Array.isArray(errs)) for (const e of errs) { if (!pageErrs.includes(e)) pageErrs.push(e); }
      const urls = await ev(`performance.getEntriesByType('resource').map(r => r.name)`);
      if (Array.isArray(urls)) for (const u of urls) {
        try {
          const p = new URL(u).pathname;
          if (/^\/(api|v1|healthz)(\/|$)/.test(p)) netAll.add(u);
        } catch {}
      }
    } catch {}
  };
  const nav = async (path, wait = 700) => {
    await collectPage();
    await c.navigate(BASE + path);
    await sleep(wait);
  };
  const waitFor = async (expr, timeout = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await ev(expr)) return true; } catch {}
      await sleep(150);
    }
    return false;
  };
  const waitText = (part, timeout = 6000, scope = 'body') => waitFor(`(document.querySelector(${J(scope)}) || document.body).innerText.includes(${J(part)})`, timeout);
  const loc = () => ev('location.pathname + location.search');
  const shot = async (name) => {
    const p = resolve(SHOT_DIR, name.endsWith('.png') ? name : name + '.png');
    await c.screenshot(p);
    shots.push(p);
    console.log(`  [shot] ${name}`);
    return p;
  };
  return { c, ev, state, act, has, text, click, clickText, fill, nav, waitFor, waitText, loc, shot, collectPage };
}

const attachErr = (c) => {
  if (!c.console) return;
  for (const x of c.console) {
    if (x.type === 'error' || x.type === 'assert') {
      if (x.args && x.args.includes('Failed to load resource')) continue;
      consoleErrs.push(`${x.type}: ${x.args}`);
    }
  }
  for (const l of c.logs || []) consoleErrs.push(`log: ${l}`);
  c.console = [];
  c.logs = [];
};

const h = makeHelpers(await boot());
const { ev, state, act, has, text, click, clickText, fill, nav, waitFor, waitText, loc, shot } = h;

async function section(n, title, fn) {
  if (!want(n)) return;
  console.log(`\n=== ${n}. ${title} ===`);
  await fn();
}

const EXPECT_CATS = [
  ['text_generation', '文本生成'],
  ['image_generation', '图像生成'],
  ['video_generation', '视频生成'],
  ['speech_synthesis', '语音合成'],
  ['speech_recognition', '语音识别'],
  ['embedding', '向量嵌入'],
  ['rerank', '重排序'],
  ['other', '其他'],
];
let textId = '';
let videoId = '';
let selfcheckSummary = null;

/* ============================================================
 * Section 0 · 自检 + a 模型仓库直达/文案
 * ============================================================ */
await section(0, '自检与 P06 模型仓库直达/文案', async () => {
  await nav('/models/repository', 900);
  const okPage = await waitFor(`!!document.querySelector('[data-testid="page-P06"]')`, 5000);
  const body = await text();
  pass('0.1 /models/repository 直达：无登录、无白屏（P06 已渲染）', okPage && !body.includes('请登录') && !body.includes('登录'), await loc());
  pass('0.2 主按钮为「新增模型」，无「新增文本模型」', (await text('[data-testid="btn-add-model"]')).trim() === '新增模型' && !body.includes('新增文本模型'), await text('[data-testid="btn-add-model"]'));
  pass('0.3 页面文本无“文本模型/登记文本”等文本限定（“文本生成类模型”保留）', !/文本模型|登记文本/.test(body) && body.includes('文本生成类模型'), (body.match(/[^\n]*文本模型[^\n]*|[^\n]*登记文本[^\n]*/) || [''])[0]);
  const visibleCodes = await ev(`(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let hits = []; let n;
    while ((n = walker.nextNode())) {
      const s = (n.nodeValue || '').trim();
      if (!s) continue;
      const p = n.parentElement;
      if (!p || p.offsetParent === null) continue;
      if (/P0[67]/.test(s)) hits.push(s.slice(0, 60));
    }
    return hits;
  })()`);
  pass('0.4 页面无可见 P06/P07 内部编号', Array.isArray(visibleCodes) && visibleCodes.length === 0, J(visibleCodes));
  await shot('01-repo-page');

  // 自检
  const sc = await ev(`window.__v3SelfCheck()`);
  selfcheckSummary = sc && { pass: sc.pass, total: sc.total, failed: sc.failed };
  pass('0.5 window.__v3SelfCheck() 262/262 PASS', !!sc && sc.pass === true && sc.total === 262 && sc.failed === 0, J(selfcheckSummary));

  // 打开新增模型弹窗：标题「新增模型」
  await click('[data-testid="btn-add-model"]', 350);
  await waitFor(`!!document.querySelector('[data-testid="model-form"]')`, 3000);
  const modalTitle = await ev(`(document.querySelector('[data-testid="model-form"] .v3-drawer-title') || {}).innerText || ''`);
  pass('0.6 新增模型弹窗标题为「新增模型」', modalTitle.trim() === '新增模型', modalTitle);
});

/* ============================================================
 * Section 1 · b 类别下拉 8 项 + 必填
 * ============================================================ */
await section(1, '类别下拉 8 项与必填', async () => {
  if (!(await has('[data-testid="model-form"]'))) {
    await nav('/models/repository', 800);
    await click('[data-testid="btn-add-model"]', 350);
    await waitFor(`!!document.querySelector('[data-testid="model-form"]')`, 3000);
  }
  const opts = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="model-category-select"] option')].map(o => [o.value, o.textContent.trim()]))`));
  const cats = opts.filter(([v]) => v !== '');
  pass('1.1 类别下拉 8 项且顺序/文案正确（文本生成→其他）',
    opts.length === 9 && opts[0][0] === '' && opts[0][1] === '请选择模型类别' && J(cats) === J(EXPECT_CATS),
    J(cats));
  await fill('[data-testid="model-form"] input[name="modelName"]', '测试文本模型', 150);
  const beforeCount = await state(`s.models.length`);
  await click('[data-testid="btn-submit-model"]', 450);
  const err = await has('[data-testid="model-form-error"]') ? await text('[data-testid="model-form-error"]') : '';
  const afterCount = await state(`s.models.length`);
  pass('1.2 类别必填：不选类别不能提交并提示「请选择模型类别」', /请选择模型类别/.test(err) && afterCount === beforeCount && (await has('[data-testid="model-form"]')), `${err} (${beforeCount}→${afterCount})`);
  await shot('02-category-required');
});

/* ============================================================
 * Section 2 · c 新增文本生成模型 / 上下文校验 / 筛选
 * ============================================================ */
await section(2, '新增文本生成模型（上下文校验/详情/筛选）', async () => {
  if (!(await has('[data-testid="model-form"]'))) {
    await nav('/models/repository', 800);
    await click('[data-testid="btn-add-model"]', 350);
    await waitFor(`!!document.querySelector('[data-testid="model-form"]')`, 3000);
  }
  // 确保名称与类别
  await fill('[data-testid="model-form"] input[name="modelName"]', '测试文本模型', 120);
  await fill('[data-testid="model-category-select"]', 'text_generation', 200);
  pass('2.1 选择文本生成后最大上下文字段可见', await has('[data-testid="model-max-context-field"]'), '');
  const ctxSel = '[data-testid="model-max-context-field"] input[name="maxContext"]';
  const badErrs = [];
  for (const bad of ['', '0', '-1']) {
    await fill(ctxSel, bad, 120);
    await click('[data-testid="btn-submit-model"]', 380);
    const e = await has('[data-testid="model-form-error"]') ? await text('[data-testid="model-form-error"]') : '';
    badErrs.push(`${bad || '空'}:${/最大上下文须为正整数/.test(e) ? 'ok' : e || '无错误'}`);
  }
  pass('2.2 最大上下文非法（空/0/-1）均被拒并报错', badErrs.every((x) => x.endsWith(':ok')), J(badErrs));
  await fill(ctxSel, '8192', 150);
  await click('[data-testid="btn-submit-model"]', 600);
  await waitFor(`window.__v3.getState().models.some(m => m.name === '测试文本模型')`, 5000);
  const tm = await state(`s.models.find(m => m.name === '测试文本模型') || null`);
  textId = tm?.id || '';
  pass('2.3 填合法上下文 8192 保存成功（category=text_generation, maxContext=8192）',
    !!tm && tm.category === 'text_generation' && tm.maxContext === 8192 && tm.id === 'M04', J(tm && { id: tm.id, cat: tm.category, ctx: tm.maxContext }));

  // 列表出现且类别=文本生成
  await waitFor(`!!document.querySelector('[data-testid="model-row-${textId}"]')`, 5000);
  const rowTxt = await text(`[data-testid="model-row-${textId}"]`);
  pass('2.4 列表出现且类别=文本生成、上下文 8,192', rowTxt.includes('测试文本模型') && rowTxt.includes('文本生成') && rowTxt.includes('8,192'), rowTxt.slice(0, 100));

  // 详情显示类别/上下文
  await waitFor(`!!document.querySelector('[data-testid="model-detail"]')`, 4000);
  const dt = await text('[data-testid="model-detail"]');
  pass('2.5 新增后详情显示类别「文本生成」与上下文 8,192 Token', dt.includes('模型类别') && dt.includes('文本生成') && dt.includes('最大上下文') && dt.includes('8,192 Token'), dt.slice(0, 180));
  await shot('03-text-model-detail');
  await click('[data-testid="model-detail"] button[aria-label="关闭"]', 350);

  // 为文本模型录入并校验版本（供 P07 选用）
  const av = await act('addModelVersion', { modelId: textId, version: 'V1', weightUri: `mock://weights/${textId}/V1`, format: 'safetensors', sizeGb: 8, precision: 'BF16' });
  const vv = await act('validateModelVersion', { modelId: textId, versionId: 'V1' });
  pass('2.6 文本模型录入并校验版本 V1（可用）', av.ok && vv.ok, av.error || vv.error || `ver=${vv.data?.status}`);

  // 类别筛选
  await fill('[data-testid="model-category-filter"]', '文本生成', 300);
  const textRows = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^="model-row-"]')].map(r => r.getAttribute('data-testid').replace('model-row-', '')))`));
  pass('2.7 筛选「文本生成」包含新文本模型', textRows.includes(textId) && textRows.includes('M01') && textRows.includes('M02'), J(textRows));
  await shot('04-category-filter-text');
  await fill('[data-testid="model-category-filter"]', '图像生成', 300);
  const imgRows = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^="model-row-"]')].map(r => r.getAttribute('data-testid')))`));
  pass('2.8 其他类别（图像生成）不含文本模型', !imgRows.includes(`model-row-${textId}`), J(imgRows));
  await fill('[data-testid="model-category-filter"]', '', 250);
});

/* ============================================================
 * Section 3 · c 新增视频生成模型（上下文隐藏/范围/禁用创建配方/筛选）
 * ============================================================ */
await section(3, '新增视频生成模型（仅登记范围）', async () => {
  await nav('/models/repository', 700);
  await click('[data-testid="btn-add-model"]', 350);
  await waitFor(`!!document.querySelector('[data-testid="model-form"]')`, 3000);
  await fill('[data-testid="model-form"] input[name="modelName"]', '测试视频模型', 120);
  await fill('[data-testid="model-provider-input"], [data-testid="model-form"] input[name="provider"]', '测试提供方', 120);
  await fill('[data-testid="model-category-select"]', 'video_generation', 200);
  pass('3.1 选择视频生成后最大上下文字段隐藏/不适用', !(await has('[data-testid="model-max-context-field"]')), '');
  await click('[data-testid="btn-submit-model"]', 600);
  await waitFor(`window.__v3.getState().models.some(m => m.name === '测试视频模型')`, 5000);
  const vm = await state(`s.models.find(m => m.name === '测试视频模型') || null`);
  videoId = vm?.id || '';
  pass('3.2 不填上下文可保存成功（category=video_generation, maxContext=0）',
    !!vm && vm.category === 'video_generation' && vm.maxContext === 0 && vm.id === 'M05', J(vm && { id: vm.id, cat: vm.category, ctx: vm.maxContext }));

  await waitFor(`!!document.querySelector('[data-testid="model-detail"]')`, 4000);
  let dt = await text('[data-testid="model-detail"]');
  pass('3.3 详情显示类别「视频生成」、上下文不适用与范围提示',
    dt.includes('视频生成') && dt.includes('不适用') && dt.includes('仅支持登记与权重版本管理') && dt.includes('生产配方、QA 与在线推理投产仅支持文本生成类模型'),
    dt.slice(0, 220));

  // 录入并校验一个版本，检查创建配方入口禁用 + 范围说明
  await click('[data-testid="btn-add-version"]', 350);
  await waitFor(`!!document.querySelector('[data-testid="version-form"]')`, 3000);
  await click('[data-testid="btn-fill-version-sample"]', 200);
  await fill('[data-testid="version-form"] input[name="weightUri"]', `mock://weights/${videoId}/V1`, 120);
  await click('[data-testid="btn-submit-version"]', 550);
  await waitFor(`window.__v3.getState().models.find(m => m.id === ${J(videoId)})?.versions.length === 1`, 4000);
  await click('[data-testid="btn-validate-version"]', 650);
  await waitFor(`window.__v3.getState().models.find(m => m.id === ${J(videoId)})?.versions[0]?.status === 'valid'`, 5000);
  const vState = await state(`(() => { const m = s.models.find(x => x.id === ${J(videoId)}); return m ? [m.versions.length, m.versions[0]?.status] : null; })()`);
  pass('3.4 视频模型可录入并校验权重版本（仅版本管理）', vState && vState[0] === 1 && vState[1] === 'valid', J(vState));
  const scopeHint = await has('[data-testid="version-scope-hint"]') ? await text('[data-testid="version-scope-hint"]') : '';
  const btnDisabled = await ev(`!!document.querySelector('[data-testid="btn-create-recipe-from-version"]')?.disabled`);
  pass('3.5 非文本模型「创建配方」入口禁用并说明范围（仅文本生成类模型支持…）',
    btnDisabled === true && /仅文本生成类模型支持/.test(scopeHint) && /仅支持登记与权重版本管理/.test(scopeHint), `${btnDisabled} :: ${scopeHint}`);
  await shot('05-video-model-detail');
  await click('[data-testid="model-detail"] button[aria-label="关闭"]', 350);

  const vRow = await text(`[data-testid="model-row-${videoId}"]`);
  pass('3.6 列表/详情显示视频生成及「仅登记与权重版本管理」范围提示', vRow.includes('视频生成') && vRow.includes('仅登记与权重版本管理'), vRow.slice(0, 140));
  await fill('[data-testid="model-category-filter"]', '视频生成', 300);
  const vidRows = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^="model-row-"]')].map(r => r.getAttribute('data-testid')))`));
  pass('3.7 筛选「视频生成」只显示视频模型', J(vidRows) === J([`model-row-${videoId}`]), J(vidRows));
  await fill('[data-testid="model-category-filter"]', '文本生成', 300);
  const texRows2 = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^="model-row-"]')].map(r => r.getAttribute('data-testid')))`));
  pass('3.8 筛选「文本生成」不含视频模型', !texRows2.includes(`model-row-${videoId}`) && texRows2.includes(`model-row-${textId}`), J(texRows2));
  await fill('[data-testid="model-category-filter"]', '', 250);
});

/* ============================================================
 * Section 4 · d P07 生产配方范围准入
 * ============================================================ */
await section(4, 'P07 生产配方仅文本生成可选/深链与动作拒绝', async () => {
  await nav('/models/recipes', 900);
  await waitFor(`!!document.querySelector('[data-testid="page-P07"]')`, 5000);
  const p07Body = await text();
  pass('4.0 P07 直达无 P06/P07 可见编号', !/P06|P07/.test(p07Body), (p07Body.match(/[^\n]*P0[67][^\n]*/) || [''])[0]);

  // 新建配方模型下拉仅列文本生成模型
  await click('[data-testid="btn-new-recipe"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="recipe-form"]')`, 3000);
  const newOpts = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="recipe-model-select"] option')].map(o => [o.value, o.textContent.trim()]))`));
  const newVals = newOpts.map(([v]) => v).filter(Boolean);
  pass('4.1 新建配方模型下拉仅列文本生成模型（含 M01/M02/M03/新文本模型，不含视频模型）',
    newVals.includes('M01') && newVals.includes('M02') && newVals.includes('M03') && newVals.includes(textId) && !newVals.includes(videoId)
    && newOpts.filter(([v]) => v).every(([, t]) => !t.includes('测试视频模型')),
    J(newOpts));
  const helpTxt = await text('[data-testid="recipe-form"]');
  pass('4.2 新建配方说明仅文本生成类模型可进入', helpTxt.includes('仅列出文本生成类模型'), '');
  // 尝试切换为视频模型（下拉无此选项，changeModel 防御）
  await fill('[data-testid="recipe-model-select"]', videoId, 350);
  const afterChange = await state(`(() => { const el = document.querySelector('[data-testid="recipe-model-select"]'); return el ? el.value : 'no-el'; })()`);
  const scopeAfterChange = await has('[data-testid="recipe-scope-hint"]') ? await text('[data-testid="recipe-scope-hint"]') : '';
  pass('4.3 新建配方无法选中视频模型（值保持文本模型/提示范围）', afterChange !== videoId && (/仅文本生成/.test(scopeAfterChange) || afterChange === '' || newVals.includes(afterChange)), `${afterChange} :: ${scopeAfterChange}`);
  await clickText('取消', '[data-testid="recipe-form"] button', 350);

  // 复制模板：模型下拉仅文本生成模型
  await click('[data-testid="btn-copy-template-R01"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="recipe-copy-modal"]')`, 3000);
  const copyOpts = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="recipe-copy-modal"] select[name="copyModelId"] option')].map(o => [o.value, o.textContent.trim()]))`));
  const copyVals = copyOpts.map(([v]) => v).filter(Boolean);
  pass('4.4 复制模板模型下拉仅列文本生成模型，视频模型不在可选列表',
    copyVals.includes('M01') && copyVals.includes(textId) && !copyVals.includes(videoId)
    && copyOpts.filter(([v]) => v).every(([, t]) => !t.includes('测试视频模型')),
    J(copyOpts));
  await shot('07-p07-copy-models');
  await clickText('取消', '[data-testid="recipe-copy-modal"] button', 350);

  // 深链带非文本模型参数 → 拒绝并可读范围提示
  await nav(`/models/recipes?action=new&modelId=${encodeURIComponent(videoId)}`, 900);
  await waitFor(`!!document.querySelector('[data-testid="recipe-form"]')`, 3000);
  const deepHint = await has('[data-testid="recipe-scope-hint"]') ? await text('[data-testid="recipe-scope-hint"]') : '';
  const saveDisabled = await ev(`!!document.querySelector('[data-testid="btn-save-recipe-draft"]')?.disabled`);
  pass('4.5 带非文本模型深链参数被拒且原因可读（含“仅文本生成/仅支持登记”）',
    /仅文本生成类模型支持/.test(deepHint) && /视频生成/.test(deepHint) && /仅支持登记与权重版本管理/.test(deepHint) && saveDisabled === true,
    `${saveDisabled} :: ${deepHint}`);
  await shot('06-p07-deeplink-scope');
  await clickText('取消', '[data-testid="recipe-form"] button', 350);

  // action createRecipe({modelId: video,...}) 被拒
  const crRej = await act('createRecipe', {
    name: '视频配方应被拒', modelId: videoId, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01',
  });
  pass('4.6 createRecipe({modelId: video}) 被拒且原因可读（MODEL_SCOPE，含仅文本生成）',
    !crRej.ok && /仅文本生成类模型支持/.test(crRej.error || '') && /视频生成/.test(crRej.error || '') && crRej.code === 'MODEL_SCOPE',
    `${crRej.code || ''} ${crRej.error || ''}`);
  const cpRej = await act('createRecipeFromTemplate', { templateId: 'TPL-R01', modelId: videoId, versionId: 'V1', name: '视频模板复制应被拒' });
  pass('4.7 createRecipeFromTemplate({modelId: video}) 被拒且原因可读', !cpRej.ok && /仅文本生成类模型支持/.test(cpRej.error || ''), cpRej.error || '');
  const copyRej = await act('copyRecipe', { recipeId: 'R01', modelId: videoId, versionId: 'V1', name: '视频复制应被拒' });
  pass('4.8 copyRecipe({modelId: video}) 被拒且原因可读', !copyRej.ok && /仅文本生成类模型支持/.test(copyRej.error || ''), copyRej.error || '');

  // 既有 R01/R02 正常打开
  await nav('/models/recipes?id=R01', 850);
  await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
  const r01 = await text('[data-testid="recipe-detail"]');
  pass('4.9 既有配方 R01 正常打开', r01.includes('R01') && r01.includes('Qwen3-32B H800 混合 v1'), r01.slice(0, 120));
  await nav('/models/recipes?id=R02', 850);
  await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
  const r02 = await text('[data-testid="recipe-detail"]');
  pass('4.10 既有配方 R02 正常打开', r02.includes('R02') && r02.includes('Qwen3-32B 910B 混合 v1'), r02.slice(0, 120));
  // 文本模型正常可建配方
  const crOk = await act('createRecipe', {
    name: '测试文本模型配方', modelId: textId, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01',
  });
  pass('4.11 文本生成模型正常可建配方（草稿）', crOk.ok && crOk.data?.modelId === textId && crOk.data?.status === 'draft', crOk.error || J(crOk.data && { id: crOk.data.id, m: crOk.data.modelId }));
  if (crOk.ok) {
    await nav(`/models/recipes?id=${encodeURIComponent(crOk.data.id)}`, 850);
    await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
    const newDet = await text('[data-testid="recipe-detail"]');
    pass('4.12 新文本模型配方详情正常展示', newDet.includes('测试文本模型配方') && newDet.includes('测试文本模型'), newDet.slice(0, 140));
  }
});

/* ============================================================
 * Section 5 · e 旧数据兼容（真实 v2 形状：version=2、models 无 category）
 * ============================================================ */
await section(5, '旧 v2 数据兼容迁移（不强制重置）', async () => {
  const port2 = DEFAULT_PORT + 1;
  const profile2 = mkdtempSync(resolve(tmpdir(), 'tf-modelcat-v2-'));
  const c2 = await boot({ port: port2, profile: profile2 });
  const h2 = makeHelpers(c2);
  await c2.navigate(BASE + '/overview');
  await sleep(900);
  await h2.waitFor(`!!document.querySelector('[data-testid="page-P01"]')`, 6000);
  // 干净加载即 ops 演示数据（正常加载不清空）
  const clean = await h2.state(`({ models: s.models.length, recipes: s.recipes.length, requests: s.requests.length, lines: s.lines.length })`);
  pass('5.1 正常干净加载保留 ops 演示数据（模型 3/配方 5/请求>0/产线 3）',
    clean.models === 3 && clean.recipes === 5 && clean.requests > 0 && clean.lines === 3, J(clean));

  const old = JSON.parse(JSON.stringify(await h2.state(`s`)));
  old.version = 2;
  for (const m of old.models) delete m.category;
  const m99 = JSON.parse(JSON.stringify(old.models[0]));
  Object.assign(m99, { id: 'M99', name: '旧自定义文本模型', provider: '旧提供方', params: '7B', maxContext: 4096, description: '旧 v2 自定义模型（保留）', versions: [] });
  delete m99.category;
  old.models.push(m99);
  const r99 = JSON.parse(JSON.stringify(old.recipes.find((r) => r.id === 'R02')));
  Object.assign(r99, { id: 'R99', name: '旧自定义配方（保留）', source: 'custom', status: 'draft', baselineId: null, version: 1 });
  old.recipes.push(r99);
  const reqBase = JSON.parse(JSON.stringify(old.requests.find((r) => !r.isSample) || old.requests[0]));
  const oldReq = { ...reqBase, id: 'REQ-V2-OLD', requestNo: 'V2-REQ', timestamp: '2027-01-02T10:30:00+08:00', isSample: false };
  old.requests.push(oldReq);
  old.clock = '2027-01-02T10:30:00+08:00';
  old.faults.endpointFail = true;
  old.audit.push({ id: 'AUD-V2-1', at: old.clock, actor: '旧用户', actorRole: '管理员', action: 'old.v2', actionLabel: '旧 v2 操作', objectType: 'model', objectId: 'M99', objectName: '旧自定义文本模型', result: 'ok' });
  const beforeRecipeCount = old.recipes.length;
  const beforeReqCount = old.requests.length;
  const beforeImages = (old.imageVersions || []).map((i) => `${i.id}:${i.status}`).join(',');
  const oldJson = JSON.stringify(old);

  await h2.ev(`(() => {
    localStorage.setItem('tf.v3.mock.v1.scenario.ops', ${J(oldJson)});
    localStorage.setItem('tf.v3.mock.v1.active', 'ops');
    localStorage.removeItem('tf.v3.mock.v1.scenario.fresh');
    localStorage.removeItem('tf.v3.mock.v1.identity');
    return true;
  })()`);
  await h2.ev(`location.reload()`).catch(() => {});
  await sleep(1100);
  await h2.waitFor(`!!document.querySelector('[data-testid="page-P01"]')`, 6000);
  const mig = await h2.state(`(() => {
    const m = s;
    return JSON.parse(JSON.stringify({
      version: m.version, clock: m.clock, endpointFail: m.faults.endpointFail,
      models: m.models.map(x => ({ id: x.id, name: x.name, category: x.category, maxContext: x.maxContext })),
      recipes: m.recipes.length, r99: m.recipes.find(r => r.id === 'R99')?.name,
      requests: m.requests.length, oldReq: m.requests.some(r => r.requestNo === 'V2-REQ'),
      audit: m.audit.some(a => a.id === 'AUD-V2-1'), images: (m.imageVersions || []).map(i => i.id + ':' + i.status).join(','),
      lines: m.lines.length, factory: m.factory && m.factory.id, nodes: m.nodes.length,
    }));
  })()`);
  pass('5.2 不回 seed/不重置：时钟 10:30、endpointFail、对象/请求/产线/镜像保留',
    mig.version === 3 && mig.clock === '2027-01-02T10:30:00+08:00' && mig.endpointFail === true
    && mig.recipes === beforeRecipeCount && mig.r99 === '旧自定义配方（保留）'
    && mig.requests === beforeReqCount && mig.oldReq === true && mig.audit === true
    && mig.images === beforeImages && mig.lines === 3 && mig.factory === 'F01' && mig.nodes === 8,
    J({ v: mig.version, clock: mig.clock, ep: mig.endpointFail, rec: mig.recipes, req: mig.requests, img: mig.images, lines: mig.lines }));
  pass('5.3 models 全部自动补 category=text_generation（含 M99，保留 maxContext）',
    mig.models.length === 4 && mig.models.every((m) => m.category === 'text_generation')
    && mig.models.find((m) => m.id === 'M99')?.name === '旧自定义文本模型' && mig.models.find((m) => m.id === 'M99')?.maxContext === 4096,
    J(mig.models));

  const stored1 = JSON.parse(await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`));
  pass('5.4 迁移结果写回 localStorage（version=3，models 已带 category）',
    stored1.version === 3 && stored1.models.length === 4 && stored1.models.every((m) => m.category === 'text_generation')
    && stored1.requests.some((r) => r.requestNo === 'V2-REQ') && stored1.audit.some((a) => a.id === 'AUD-V2-1'),
    `v=${stored1.version} models=${stored1.models.map((m) => m.id + ':' + m.category).join(',')}`);
  const lsStr1 = await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`);

  // 页面正常 + 旧自定义模型展示类别
  await h2.nav('/models/repository', 900);
  await h2.waitFor(`!!document.querySelector('[data-testid="model-row-M99"]')`, 5000);
  const migRow = await h2.text('[data-testid="model-row-M99"]');
  pass('5.5 迁移后 P06 页面正常，旧自定义模型显示类别「文本生成」',
    migRow.includes('旧自定义文本模型') && migRow.includes('文本生成') && migRow.includes('4,096'),
    migRow.slice(0, 130));
  await h2.shot('08-migration-ops');
  const p06Text = await h2.text();
  pass('5.6 迁移后列表含 4 个模型（M01-M03+M99）无报错', p06Text.includes('共 4 个模型') && p06Text.includes('旧自定义配方') === false, (p06Text.match(/共 \d+ 个模型/) || [''])[0]);

  // 再刷新幂等
  await c2.navigate(BASE + '/models/repository');
  await sleep(1000);
  const lsStr2 = await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`);
  pass('5.7 再次刷新幂等（localStorage 不重写/不回退）', lsStr1 === lsStr2, `${lsStr1.length}/${lsStr2.length}`);
  const migAgain = await h2.state(`({ v: s.version, cats: s.models.map(m => m.category).join(','), r99: s.recipes.some(r => r.id === 'R99'), req: s.requests.some(r => r.requestNo === 'V2-REQ') })`);
  pass('5.8 刷新后仍保留用户数据且类别稳定', migAgain.v === 3 && migAgain.cats === 'text_generation,text_generation,text_generation,text_generation' && migAgain.r99 && migAgain.req, J(migAgain));
  attachErr(c2);
  c2.clean();
});

/* ============================================================
 * Section 6 · f 基础回归 + 全局检查
 * ============================================================ */
await section(6, '基础回归（/→/overview、P22、旧入口、自检）', async () => {
  await ev(`window.__v3.setIdentity('operator')`); await sleep(200);
  await ev(`window.__v3.switchScenario('ops')`); await sleep(200);
  await ev(`window.__v3.resetScenario()`); await sleep(400);
  await nav('/', 900);
  await waitFor(`!!document.querySelector('[data-testid="page-P01"]')`, 6000);
  const l = await loc();
  pass('6.1 / → /overview 默认落地', l === '/overview', l);
  const t = await text();
  pass('6.2 /overview 数值不变：8 台/64 卡/3 条/2 个/86.4 亿/¥12,480/99.98%',
    t.includes('8 台 / 64 卡') && t.includes('3 条') && t.includes('2 个') && t.includes('86.4 亿') && t.includes('¥12,480') && t.includes('99.98%'),
    t.slice(0, 140).replace(/\n/g, ' '));

  await nav('/models/images', 850);
  await waitFor(`!!document.querySelector('[data-testid="page-P22"]')`, 5000);
  const imgTxt = await text();
  pass('6.3 P22 推理镜像列表仍正常（IV-01/IV-02，vLLM 0.7.2）',
    await has('[data-testid="image-row-IV-01"]') && await has('[data-testid="image-row-IV-02"]')
    && imgTxt.includes('IV-01') && imgTxt.includes('IV-02') && imgTxt.includes('vLLM') && imgTxt.includes('0.7.2'),
    imgTxt.slice(0, 100).replace(/\n/g, ' '));

  await nav('/services/apps', 900);
  const lApps = await loc();
  const appsTxt = await text();
  pass('6.4 旧 /services/apps → /services/bindings 并带下线提示',
    lApps === '/services/bindings' && appsTxt.includes('业务应用入口已下线') && appsTxt.includes('模型服务'), `${lApps} :: ${(appsTxt.match(/业务应用入口已下线[^\n]*/) || [''])[0]}`);

  const sc = await ev(`window.__v3SelfCheck()`);
  pass('6.5 window.__v3SelfCheck() 在回归后仍 262/262', !!sc && sc.pass === true && sc.total === 262 && sc.failed === 0, J({ pass: sc?.pass, total: sc?.total, failed: sc?.failed }));
});

await section(7, '全局 console/网络检查', async () => {
  await h.collectPage();
  attachErr(h.c);
  const bad = [...netAll];
  pass('7.1 全局无 /api|/v1|/healthz 请求', bad.length === 0, bad.slice(0, 5).join(','));
  const errs = [...consoleErrs, ...pageErrs];
  const realErrs = errs.filter((e) => !/favicon|ResizeObserver|Failed to load resource/.test(String(e)));
  pass('7.2 全局无 console/page error', realErrs.length === 0, realErrs.slice(0, 6).join(' || '));
});

// ---- 汇总 ----
const failed = results.filter((r) => !r.ok);
console.log(`\n== MODELCAT SMOKE ${results.length - failed.length}/${results.length} PASS ==`);
if (failed.length) for (const f of failed) console.log(` - FAIL: ${f.name} ${f.detail ? '· ' + f.detail : ''}`);
console.log(`shots: ${shots.length} → ${SHOT_DIR}`);
writeFileSync(resolve(__dir, 'modelcat-smoke-results.json'), JSON.stringify({
  at: new Date().toISOString(), base: BASE, total: results.length, passed: results.length - failed.length, failed: failed.length,
  selfcheck: selfcheckSummary, results, shots,
}, null, 2));

try { h.c.clean(); } catch {}
process.exit(failed.length ? 1 : 0);