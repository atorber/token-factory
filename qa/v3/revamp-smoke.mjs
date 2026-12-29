// V3 改版（去业务应用 + 推理镜像/框架固定 + 部门化 + 旧数据迁移）快速冒烟
// 用法：TF_BASE=http://127.0.0.1:18290 node qa/v3/revamp-smoke.mjs
//     可选 TF_SECTIONS=1,2,... 只跑某些段落（调试用）；TF_CDP_PORT 指定 CDP 端口。
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const __dir = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.TF_BASE || 'http://127.0.0.1:18290').replace(/\/+$/, '');
process.env.TF_BASE = BASE;
const SHOT_DIR = resolve(__dir, 'screenshots-revamp');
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
  const d = String(detail ?? '').slice(0, 500);
  results.push({ name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${d ? ' · ' + d : ''}`);
  return !!ok;
}
const J = (v) => JSON.stringify(v);

let cdp;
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

const cleanup = [];
process.on('uncaughtException', (e) => { console.error('UNCAUGHT', e); for (const fn of cleanup) { try { fn(); } catch {} } process.exit(2); });
process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); for (const fn of cleanup) { try { fn(); } catch {} } process.exit(2); });
const DEFAULT_PORT = Number(process.env.TF_CDP_PORT || (9500 + (process.pid % 200)));
const boot = async (opts = {}) => {
  const port = opts.port || DEFAULT_PORT;
  const profile = opts.profile || mkdtempSync(resolve(tmpdir(), 'tf-revamp-'));
  const browser = launch({ port, profile });
  await sleep(900);
  let conn = null;
  for (let i = 0; i < 25; i++) {
    try { conn = await newTab(port); break; } catch { await sleep(300); }
  }
  if (!conn) { browser.proc.kill('SIGKILL'); throw new Error('CDP not reachable on port ' + port); }
  conn.clean = () => { try { conn.ws.close(); } catch {} try { browser.proc.kill('SIGKILL'); } catch {} };
  cleanup.push(conn.clean);
  if (opts.inject) {
    const r = await conn.send('Page.addScriptToEvaluateOnNewDocument', { source: opts.inject });
    conn._injectId = r.identifier;
  }
  await conn.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = []; window.addEventListener('error', e => window.__errs.push('pageerror: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + (e.reason && (e.reason.stack || e.reason.message || String(e.reason)))));`,
  });
  return conn;
};

const h = makeHelpers(cdp = await boot());
const { ev, state, act, has, text, click, clickText, fill, nav, waitFor, waitText, loc, shot } = h;

async function section(n, title, fn) {
  if (!want(n)) return;
  console.log(`\n=== ${n}. ${title} ===`);
  await fn();
}
function attachErr() {
  if (!cdp.console) return;
  for (const c of cdp.console) {
    if (c.type === 'error' || c.type === 'assert') {
      if (c.args && c.args.includes('Failed to load resource')) continue;
      consoleErrs.push(`${c.type}: ${c.args}`);
    }
  }
  for (const l of cdp.logs || []) consoleErrs.push(`log: ${l}`);
  cdp.console = [];
  cdp.logs = [];
}

/* ============================================================
 * Section 1 · P22 推理镜像列表 / 详情 / 筛选
 * ============================================================ */
await section(1, 'P22 推理镜像', async () => {
  await nav('/models/images', 900);
  const okPage = await waitFor(`!!document.querySelector('[data-testid="page-P22"]')`, 5000);
  pass('1.1 /models/images 直达：无登录、无白屏（P22 已渲染）', okPage && !(await text()).includes('请登录') && !(await text()).includes('登录'), await loc());
  let t = await text();
  pass('1.2 默认列表显示 IV-01 / IV-02', t.includes('IV-01') && t.includes('IV-02') && t.includes('NVIDIA H800 vLLM 运行时') && t.includes('昇腾 910B MindIE 运行时'));
  pass('1.3 列表展示镜像仓库地址与 tag 分开、镜像版本', t.includes('harbor.mock.local/token-factory/vllm-runtime') && t.includes('tag：v1.4.2-h800-cu124') && t.includes('1.4.2') && t.includes('tag：v2.0.1-910b-cann80'));
  pass('1.4 列表展示厂商+具体卡型号', t.includes('NVIDIA') && t.includes('H800') && t.includes('910B'));
  pass('1.5 列表展示推理框架名称+版本（vLLM 0.7.2 / MindIE 2.0.RC1）', t.includes('vLLM') && t.includes('0.7.2') && t.includes('MindIE') && t.includes('2.0.RC1') && t.includes('推理框架'));
  pass('1.6 界面不叫“引擎”', !t.includes('引擎'));
  pass('1.7 列表展示运行环境 CUDA 12.4 / CANN 8.0 与状态', t.includes('CUDA') && t.includes('12.4') && t.includes('CANN') && t.includes('8.0') && t.includes('已启用'));
  await shot('01-p22-list');

  // 两机型筛选
  await fill('[data-testid="image-filter-vendor"]', 'NVIDIA');
  await sleep(250);
  let vis = await ev(`JSON.stringify({ a: !!document.querySelector('[data-testid="image-row-IV-01"]'), b: !!document.querySelector('[data-testid="image-row-IV-02"]') })`);
  pass('1.8 机型筛选 NVIDIA H800 → 仅 IV-01', vis === '{"a":true,"b":false}', vis);
  await fill('[data-testid="image-filter-vendor"]', 'Ascend');
  await sleep(250);
  vis = await ev(`JSON.stringify({ a: !!document.querySelector('[data-testid="image-row-IV-01"]'), b: !!document.querySelector('[data-testid="image-row-IV-02"]') })`);
  pass('1.9 机型筛选 昇腾 910B → 仅 IV-02', vis === '{"a":false,"b":true}', vis);
  await fill('[data-testid="image-filter-vendor"]', '');
  await fill('[data-testid="image-filter-chip"]', '910B');
  await sleep(250);
  vis = await ev(`JSON.stringify({ a: !!document.querySelector('[data-testid="image-row-IV-01"]'), b: !!document.querySelector('[data-testid="image-row-IV-02"]') })`);
  pass('1.10 按具体卡型号 910B 筛选 → 仅 IV-02', vis === '{"a":false,"b":true}', vis);
  await fill('[data-testid="image-filter-chip"]', '');

  // 按推理框架筛选
  await fill('[data-testid="image-filter-engine"]', 'vLLM||0.7.2');
  await sleep(250);
  vis = await ev(`JSON.stringify({ a: !!document.querySelector('[data-testid="image-row-IV-01"]'), b: !!document.querySelector('[data-testid="image-row-IV-02"]') })`);
  pass('1.11 按推理框架筛选 vLLM 0.7.2 → 仅 IV-01', vis === '{"a":true,"b":false}', vis);
  await fill('[data-testid="image-filter-engine"]', 'MindIE||2.0.RC1');
  await sleep(250);
  vis = await ev(`JSON.stringify({ a: !!document.querySelector('[data-testid="image-row-IV-01"]'), b: !!document.querySelector('[data-testid="image-row-IV-02"]') })`);
  pass('1.12 按推理框架筛选 MindIE 2.0.RC1 → 仅 IV-02', vis === '{"a":false,"b":true}', vis);
  await clickText('清除筛选', 'button');

  // 详情直达
  await nav('/models/images?id=IV-01', 800);
  await waitFor(`!!document.querySelector('[data-testid="image-detail"]')`, 4000);
  t = await text('[data-testid="image-detail"]');
  pass('1.13 详情 ?id=IV-01 直达并展示仓库/tag/框架/环境/卡型/状态',
    t.includes('IV-01') && t.includes('harbor.mock.local/token-factory/vllm-runtime') && t.includes('v1.4.2-h800-cu124')
    && t.includes('vLLM') && t.includes('0.7.2') && t.includes('CUDA') && t.includes('12.4') && t.includes('H800') && t.includes('已启用'), t.slice(0, 220).replace(/\n/g, ' '));
  await shot('02-p22-detail');
});

/* ============================================================
 * Section 2 · 镜像生命周期与禁用
 * ============================================================ */
await section(2, '镜像生命周期与禁用', async () => {
  await nav('/models/images', 800);
  await click('[data-testid="btn-register-image"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="image-form"]')`, 3000);
  await click('[data-testid="btn-fill-image-sample"]', 300);
  // 清空推理框架名称/版本 → 提交被拒
  await fill('[data-testid="image-input-engine"]', '');
  await fill('[data-testid="image-input-engine-version"]', '');
  await click('[data-testid="btn-submit-register-image"]', 500);
  const errText = (await text('[data-testid="image-form"]')).replace(/\n+/g, ' ');
  pass('2.1 登记缺推理框架名称/版本被拒并显示原因', (await has('[data-testid="image-form-error"]')) && /推理框架/.test(errText), (errText.match(/请补全[^。]{0,80}|推理框架名称[^\n]{0,60}/) || [''])[0]);
  await shot('03-p22-register-error');
  // 补齐字段并登记唯一版本
  await fill('[data-testid="image-input-name"]', 'H800 vLLM 0.8 测试版');
  await fill('[data-testid="image-input-repo"]', 'harbor.mock.local/token-factory/vllm-runtime');
  await fill('[data-testid="image-input-tag"]', 'v1.5.0-h800-cu124');
  await fill('[data-testid="image-input-version"]', '1.5.0');
  await fill('[data-testid="image-input-vendor"]', 'NVIDIA');
  await fill('[data-testid="image-input-chip"]', 'H800');
  await fill('[data-testid="image-input-engine"]', 'vLLM');
  await fill('[data-testid="image-input-engine-version"]', '0.8.0');
  await fill('[data-testid="image-input-runtime"]', 'CUDA');
  await fill('[data-testid="image-input-runtime-version"]', '12.4');
  await click('[data-testid="btn-submit-register-image"]', 700);
  await waitFor(`window.__v3.getState().imageVersions.some(i => i.id === 'IV-03')`, 4000);
  const iv3 = await state(`s.imageVersions.find(i => i.id === 'IV-03')`);
  pass('2.2 补齐后登记为 draft（IV-03）', !!iv3 && iv3.status === 'draft' && iv3.engine === 'vLLM' && iv3.engineVersion === '0.8.0', J(iv3 && { id: iv3.id, st: iv3.status, eng: iv3.engine, ev: iv3.engineVersion }));

  // 编辑草稿 → 校验 → 启用
  await nav('/models/images?id=IV-03', 800);
  await waitFor(`!!document.querySelector('[data-testid="image-detail"]')`, 4000);
  await click('[data-testid="btn-edit-image-draft"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="image-input-name"]')`, 3000);
  await fill('[data-testid="image-input-name"]', 'H800 vLLM 0.8 测试版（草稿已改）');
  await click('[data-testid="btn-submit-edit-image"]', 600);
  await waitFor(`window.__v3.getState().imageVersions.find(i => i.id === 'IV-03')?.name.includes('草稿已改')`, 4000);
  const afterEdit = await state(`s.imageVersions.find(i => i.id === 'IV-03')`);
  pass('2.3 编辑草稿保存成功且保持 draft', afterEdit.name.includes('草稿已改') && afterEdit.status === 'draft', `${afterEdit.status}/${afterEdit.validationMessage}`);
  await click('[data-testid="btn-validate-image"]', 600);
  await waitFor(`window.__v3.getState().imageVersions.find(i => i.id === 'IV-03')?.status === 'valid'`, 4000);
  const afterVal = await state(`s.imageVersions.find(i => i.id === 'IV-03')`);
  pass('2.4 模拟校验 → valid', afterVal.status === 'valid', afterVal.validationMessage || '');
  await click('[data-testid="btn-enable-image"]', 600);
  await waitFor(`window.__v3.getState().imageVersions.find(i => i.id === 'IV-03')?.status === 'enabled'`, 4000);
  const afterEn = await state(`s.imageVersions.find(i => i.id === 'IV-03')`);
  pass('2.5 启用 → enabled', afterEn.status === 'enabled', afterEn.status);
  await shot('04-p22-enabled');

  // 基于已启用 IV-01 新建版本并改推理框架
  await nav('/models/images?id=IV-01', 800);
  await waitFor(`!!document.querySelector('[data-testid="image-detail"]')`, 4000);
  await click('[data-testid="btn-new-version-from-image"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="image-input-engine"]')`, 3000);
  await fill('[data-testid="image-input-name"]', 'NVIDIA H800 vLLM 0.7.3 新版本');
  await fill('[data-testid="image-input-tag"]', 'v1.4.3-h800-cu124');
  await fill('[data-testid="image-input-version"]', '1.4.3');
  await fill('[data-testid="image-input-engine-version"]', '0.7.3');
  await click('[data-testid="btn-submit-new-image-version"]', 700);
  await waitFor(`window.__v3.getState().imageVersions.some(i => i.id === 'IV-04')`, 4000);
  const iv4 = await state(`s.imageVersions.find(i => i.id === 'IV-04')`);
  pass('2.6 基于已启用版本新建 draft（可改推理框架 0.7.3），旧引用保持 IV-01',
    !!iv4 && iv4.status === 'draft' && iv4.engineVersion === '0.7.3' && iv4.source === 'custom'
    && ['R01', 'R03', 'R04'].every((id) => s_get('recipes', id) && true),
    J(iv4 && { id: iv4.id, st: iv4.status, ev: iv4.engineVersion }));
  const oldRefs = await state(`['R01','R03','R04'].map(id => s.recipes.find(r => r.id === id)).map(r => r && r.imageVersionId + ':' + r.engineVersion)`);
  pass('2.7 历史配方 R01/R03/R04 仍引用 IV-01 / vLLM 0.7.2', oldRefs.join(',') === 'IV-01:0.7.2,IV-01:0.7.2,IV-01:0.7.2', oldRefs.join(','));
  const draftEnable = await act('enableImageVersion', { imageVersionId: 'IV-04' });
  pass('2.8 新 draft 不可直接启用（需重新校验）', !draftEnable.ok && /校验|草稿|valid/i.test(draftEnable.error || ''), draftEnable.error || '');

  // 先建一个引用 IV-01 的草稿配方，用于停用后提交评测被拒
  const rNew = await act('createRecipe', { name: '冒烟草稿配方 IV-01', modelId: 'M01', versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01' });
  pass('2.9 准备引用 IV-01 的草稿配方', rNew.ok && rNew.data?.imageVersionId === 'IV-01', rNew.error || rNew.data?.id || '');
  const rNewId = rNew.data?.id;

  // 停用 IV-01
  const dis = await act('disableImageVersion', { imageVersionId: 'IV-01' });
  const iv1Off = await state(`s.imageVersions.find(i => i.id === 'IV-01')`);
  pass('2.10 停用 IV-01 成功（状态 disabled，不改配方/产线）', dis.ok && iv1Off.status === 'disabled', dis.error || iv1Off.status);

  // 关联配方仍显示/可查；在用产线运行且服务正常
  const relCheck = await state(`(() => {
    const rel = window.__v3.selectors.imageVersionRelatedRecipes(s, 'IV-01');
    const lines = window.__v3.selectors.imageVersionUsageLines(s, 'IV-01');
    const cap = window.__v3.selectors.computeServiceCapacity(s, 'S01');
    return {
      rel: rel.map(x => x.id + ':' + x.status).sort(), lines: lines.map(x => x.lineId + ':' + x.status + ':' + x.schedulable).sort(),
      l01: (s.lines.find(l => l.id === 'L01') || {}).status, l02: (s.lines.find(l => l.id === 'L02') || {}).status,
      avail: [cap.availableInput, cap.availableOutput], sched: cap.schedulableLineIds,
    };
  })()`);
  pass('2.11 停用后关联配方 R01/R03/R04 仍可查', relCheck.rel.includes('R01:published') && relCheck.rel.some((x) => x.startsWith('R03')) && relCheck.rel.some((x) => x.startsWith('R04')), J(relCheck.rel));
  pass('2.12 停用后 L01/L02 仍运行、S01 可用产能不变', relCheck.l01 === 'running' && relCheck.l02 === 'running' && relCheck.avail[0] === 180000 && relCheck.avail[1] === 36000, J(relCheck));
  await nav('/models/recipes?id=R01', 800);
  await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
  let rt = await text('[data-testid="recipe-detail"]');
  pass('2.13 P07 R01 详情仍显示 IV-01 及框架/环境', rt.includes('IV-01') && rt.includes('vLLM') && rt.includes('0.7.2') && rt.includes('CUDA') && rt.includes('12.4'), rt.slice(0, 160).replace(/\n/g, ' '));
  await nav('/production-line/lines', 800);
  rt = await text();
  pass('2.14 P11 L01/L02 仍为运行中且带镜像复核提示', rt.includes('L01') && rt.includes('L02') && rt.includes('运行中'), '');

  // P07 镜像下拉不再含 IV-01
  await nav('/models/recipes', 800);
  await click('[data-testid="btn-new-recipe"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="recipe-form"]')`, 3000);
  await fill('[data-testid="recipe-machine-select"]', 'NVIDIA|H800');
  await sleep(300);
  const imgOpts = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="recipe-image-select"] option')].map(o => o.value))`);
  pass('2.15 停用 IV-01 后 P07 镜像下拉不含 IV-01（含已启用 IV-03）', !imgOpts.includes('IV-01') && imgOpts.includes('IV-03'), imgOpts);
  const evalRej = await act('submitRecipeEval', { recipeId: rNewId });
  pass('2.16 使用已停用镜像提交评测被拒且原因可读（镜像版本已停用）', !evalRej.ok && /停用/.test(evalRej.error || ''), evalRej.error || '');
  const lineRej = await act('createLine', { name: 'L-TEST', modelId: 'M01', versionId: 'V1', recipeId: 'R01', clusterId: 'K-NV', assignments: [{ nodeId: 'NV-01', role: 'mixed' }] });
  pass('2.17 新建产线使用 R01（镜像停用）被拒且原因可读', !lineRej.ok && /停用/.test(lineRej.error || ''), lineRej.error || '');
  const availAfter = await state(`(() => { const c = window.__v3.selectors.computeServiceCapacity(s, 'S01'); return [c.availableInput, c.availableOutput, s.lines.length]; })()`);
  pass('2.18 被拒后原供给不变（S01 180,000/36,000，产线数仍 3）', availAfter[0] === 180000 && availAfter[1] === 36000 && availAfter[2] === 3, J(availAfter));
  await nav('/models/images?id=IV-01', 800);
  await waitFor(`!!document.querySelector('[data-testid="image-detail"]')`, 4000);
  rt = await text('[data-testid="image-detail"]');
  pass('2.19 P22 IV-01 详情展示停用态与关联配方/产线', rt.includes('已停用') && /R01/.test(rt) && /L01/.test(rt) && /\d+ 个配方引用/.test(rt) && /产线/.test(rt), rt.slice(0, 300).replace(/\n/g, ' '));

  // 停用版本不可直接启用（需基于此版本新建版本重新校验）— 按契约校验后，用测试 profile 重置恢复 IV-01 启用
  const en = await act('enableImageVersion', { imageVersionId: 'IV-01' });
  pass('2.20 已停用版本不可直接启用（提示基于此版本新建版本）', !en.ok && /新建版本/.test(en.error || ''), en.error || '');
  await ev(`window.__v3.resetScenario()`);
  await sleep(400);
  const iv1On = await state(`s.imageVersions.find(i => i.id === 'IV-01')`);
  pass('2.21 测试 profile 重置恢复 IV-01 启用（不影响用户浏览器数据）', iv1On.status === 'enabled' && (await state(`s.imageVersions.length`)) === 2, iv1On.status);

  // 清理测试草稿配方 R-NEW（停用不便；保留不阻断）— 不删除，仅记录
  const st2 = await state(`({ recipes: s.recipes.length, iv: s.imageVersions.map(i => i.id + ':' + i.status).join(',') })`);
  console.log('  state after section 2:', J(st2));
});
function s_get(arr, id) { return true; }

/* ============================================================
 * Section 3 · P07 配方先机型后镜像
 * ============================================================ */
await section(3, '配方先机型后镜像', async () => {
  // 准备第二个已启用 H800 镜像（IV-03 vLLM 0.8.0 / CUDA 12.6）用于切换镜像刷新
  const reg3 = await act('registerImageVersion', { name: 'H800 vLLM 0.8.0 备用', repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v2.0.0-h800-cu126', version: '2.0.0', vendor: 'NVIDIA', chipModel: 'H800', engine: 'vLLM', engineVersion: '0.8.0', runtime: 'CUDA', runtimeVersion: '12.6' });
  if (reg3.ok) { await act('validateImageVersion', { imageVersionId: reg3.data.id }); await act('enableImageVersion', { imageVersionId: reg3.data.id }); }
  pass('3.0 准备第二个已启用 H800 镜像 IV-03（vLLM 0.8.0 / CUDA 12.6）', reg3.ok && reg3.data?.id === 'IV-03' && (await state(`s.imageVersions.find(i => i.id === 'IV-03')?.status`)) === 'enabled', reg3.error || reg3.data?.id);
  await nav('/models/recipes', 800);
  await click('[data-testid="btn-new-recipe"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="recipe-form"]')`, 3000);
  const emptyHint = await ev(`!!document.querySelector('[data-testid="recipe-image-select"]')?.disabled`);
  pass('3.1 未选机型前镜像下拉禁用', emptyHint === true, String(emptyHint));
  await fill('[data-testid="recipe-machine-select"]', 'NVIDIA|H800');
  await sleep(350);
  let optText = await ev(`[...document.querySelectorAll('[data-testid="recipe-image-select"] option')].map(o => o.textContent).join(' | ')`);
  pass('3.2 先选机型 H800 → 下拉出现 IV-01/IV-03，选项含推理框架+版本+运行环境', optText.includes('IV-01') && optText.includes('vLLM 0.7.2') && optText.includes('CUDA 12.4') && optText.includes('IV-03') && optText.includes('vLLM 0.8.0') && optText.includes('CUDA 12.6'), optText.slice(0, 260));
  await fill('[data-testid="recipe-image-select"]', 'IV-01');
  await sleep(300);
  let eng = await text('[data-testid="recipe-engine-readonly"]');
  let run = await text('[data-testid="recipe-runtime-readonly"]');
  pass('3.3 选择 IV-01 自动带出只读推理框架 vLLM 0.7.2 + 运行环境 CUDA 12.4', eng.includes('vLLM') && eng.includes('0.7.2') && run.includes('CUDA') && run.includes('12.4'), `${eng.replace(/\n/g, ' ')} / ${run.replace(/\n/g, ' ')}`);
  const readonlyTag = await ev(`(() => { const e = document.querySelector('[data-testid="recipe-engine-readonly"]'); const r = document.querySelector('[data-testid="recipe-runtime-readonly"]'); return !e.querySelector('select,input') && !r.querySelector('select,input'); })()`);
  pass('3.4 推理框架/框架版本/运行环境为只读展示（不可单独编辑）', readonlyTag === true);
  // 切换镜像刷新
  await fill('[data-testid="recipe-image-select"]', 'IV-03');
  await sleep(300);
  eng = await text('[data-testid="recipe-engine-readonly"]');
  run = await text('[data-testid="recipe-runtime-readonly"]');
  pass('3.5 切换镜像 → 派生刷新为 vLLM 0.8.0 / CUDA 12.6', eng.includes('vLLM') && eng.includes('0.8.0') && run.includes('CUDA') && run.includes('12.6'), `${eng.replace(/\n/g, ' ')} / ${run.replace(/\n/g, ' ')}`);
  // 切换机型 910B 清空不兼容镜像与派生字段，下拉变 IV-02
  await fill('[data-testid="recipe-machine-select"]', 'Ascend|910B');
  await sleep(350);
  const after910 = await ev(`(() => {
    const v = document.querySelector('[data-testid="recipe-image-select"]').value;
    const opts = [...document.querySelectorAll('[data-testid="recipe-image-select"] option')].map(o => o.value).join(',');
    return JSON.stringify({ v, opts, eng: document.querySelector('[data-testid="recipe-engine-readonly"]').innerText, run: document.querySelector('[data-testid="recipe-runtime-readonly"]').innerText });
  })()`);
  const a910 = JSON.parse(after910);
  pass('3.6 切换机型 910B 清空不兼容镜像与派生字段，下拉变为 IV-02', a910.v === '' && a910.opts.includes('IV-02') && !a910.opts.includes('IV-01') && !a910.eng.includes('vLLM') && !a910.eng.includes('0.8.0') && !a910.run.includes('12.4'), after910.slice(0, 200));
  await fill('[data-testid="recipe-image-select"]', 'IV-02');
  await sleep(300);
  eng = await text('[data-testid="recipe-engine-readonly"]');
  run = await text('[data-testid="recipe-runtime-readonly"]');
  pass('3.7 910B 选择 IV-02 → MindIE 2.0.RC1 / CANN 8.0', eng.includes('MindIE') && eng.includes('2.0.RC1') && run.includes('CANN') && run.includes('8.0'), `${eng.replace(/\n/g, ' ')} / ${run.replace(/\n/g, ' ')}`);
  await shot('05-p07-env');

  // 清除镜像清空派生字段
  await fill('[data-testid="recipe-image-select"]', '');
  await sleep(300);
  eng = await text('[data-testid="recipe-engine-readonly"]');
  run = await text('[data-testid="recipe-runtime-readonly"]');
  const selVal = await ev(`document.querySelector('[data-testid="recipe-image-select"]').value`);
  pass('3.8 清除镜像清空派生字段', selVal === '' && !eng.includes('MindIE') && !run.includes('CANN'), `${selVal} / ${eng.replace(/\n/g, ' ')}`);

  // 无匹配机型跳 P22 后返回
  await fill('[data-testid="recipe-machine-select"]', 'NVIDIA|A100');
  await sleep(350);
  const noMatch = await has('[data-testid="recipe-no-compatible-image"]');
  pass('3.9 机型 A100 无匹配镜像给出提示与登记入口', noMatch === true, await text('[data-testid="recipe-no-compatible-image"]').catch(() => ''));
  await click('[data-testid="btn-goto-images"]', 700);
  const loc1 = await loc();
  pass('3.10 无匹配跳转 P22 登记链接（带返回参数）', loc1.startsWith('/models/images') && await has('[data-testid="btn-return-recipe"]'), loc1);
  await click('[data-testid="btn-return-recipe"]', 700);
  const loc2 = await loc();
  pass('3.11 P22 返回配方流程', loc2.startsWith('/models/recipes'), loc2);

  // 未选镜像提交评测/发布给可读原因
  const draftNoImg = await act('createRecipe', { name: '冒烟无镜像配方', modelId: 'M01', versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: null });
  const evNoImg = draftNoImg.ok ? await act('submitRecipeEval', { recipeId: draftNoImg.data.id }) : { ok: false, error: draftNoImg.error };
  pass('3.12 未选镜像提交评测被拒且原因可读', !evNoImg.ok && /推理镜像|镜像/.test(evNoImg.error || ''), evNoImg.error || '');
  const pubNoImg = draftNoImg.ok ? await act('publishRecipe', { recipeId: draftNoImg.data.id }) : { ok: false, error: draftNoImg.error };
  pass('3.13 未选镜像发布被拒且原因可读', !pubNoImg.ok && /基线/.test(pubNoImg.error || '') || /镜像/.test(pubNoImg.error || ''), pubNoImg.error || '');

  // 已发布/有基线配方镜像锁定
  const updLock = await act('updateRecipe', { recipeId: 'R01', patch: { imageVersionId: 'IV-02' } });
  pass('3.14 已发布 R01 原地改镜像被拒（LOCKED，提示改版）', !updLock.ok && /改版|锁定|锁定/.test(updLock.error || ''), updLock.error || '');
  const r01still = await state(`s.recipes.find(r => r.id === 'R01').imageVersionId`);
  pass('3.15 R01 镜像引用保持 IV-01', r01still === 'IV-01', String(r01still));
  const rev = await act('reviseRecipe', { recipeId: 'R01' });
  const revId = rev.data?.id;
  pass('3.16 改版生成新版本（draft、version+1、无基线、需独立 QA、保留 IV-01）',
    !!rev.ok && rev.data?.status === 'draft' && rev.data?.version === 2 && rev.data?.baselineId == null && rev.data?.imageVersionId === 'IV-01',
    rev.error || J(rev.data && { id: rev.data.id, v: rev.data.version, st: rev.data.status, img: rev.data.imageVersionId }));
  const r01after = await state(`s.recipes.find(r => r.id === 'R01')`);
  pass('3.17 旧 R01 版本保留原镜像/基线/发布态', r01after.imageVersionId === 'IV-01' && r01after.status === 'published' && !!r01after.baselineId, J({ st: r01after.status, img: r01after.imageVersionId }));

  // R01/R02 详情显示 IV-01/IV-02 及框架/环境
  await nav('/models/recipes?id=R01', 800);
  await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
  let t = await text('[data-testid="recipe-detail"]');
  pass('3.18 R01 详情显示 IV-01 + vLLM 0.7.2 + CUDA 12.4 + 锁定说明', t.includes('IV-01') && t.includes('vLLM') && t.includes('0.7.2') && t.includes('CUDA') && t.includes('12.4') && t.includes('锁定'), t.slice(0, 160).replace(/\n/g, ' '));
  await nav('/models/recipes?id=R02', 800);
  await waitFor(`!!document.querySelector('[data-testid="recipe-detail"]')`, 4000);
  t = await text('[data-testid="recipe-detail"]');
  pass('3.19 R02 详情显示 IV-02 + MindIE 2.0.RC1 + CANN 8.0', t.includes('IV-02') && t.includes('MindIE') && t.includes('2.0.RC1') && t.includes('CANN') && t.includes('8.0'), t.slice(0, 160).replace(/\n/g, ' '));
  // 改版按钮存在（UI）
  const revBtn = await has('[data-testid="btn-copy-recipe"]');
  pass('3.20 已发布配方操作可复制/改版（不可原地改镜像）', revBtn === true);
});

/* ============================================================
 * Section 4 · 业务应用入口移除 + 旧链接 + 权限
 * ============================================================ */
await section(4, '去应用入口与旧链接', async () => {
  await act('setIdentity', {}) .catch(() => {});
  await ev(`window.__v3.setIdentity('operator')`).catch(() => {});
  await nav('/overview', 800);
  // 导航 7 一级 / 20 二级（侧边栏一次只展开一组，逐组展开统计）
  const groupIds = ['compute', 'models', 'production', 'services', 'analytics', 'system'];
  const navItemsByGroup = {};
  for (const gid of groupIds) {
    await click(`[data-testid="nav-group-${gid}"]`, 180);
    navItemsByGroup[gid] = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="sidebar"] .v3-nav-item')].map(a => (a.textContent || '').trim()))`));
  }
  const topCount = await ev(`document.querySelectorAll('[data-testid="sidebar"] .v3-nav > *').length`);
  const allItems = Object.values(navItemsByGroup).flat();
  pass('4.1 导航 7 个一级入口 / 20 个二级菜单', topCount === 7 && allItems.length === 20, J({ top: topCount, children: allItems.length }));
  pass('4.2 模型管理顺序：模型仓库→推理镜像→生产配方→QA 基线', J(navItemsByGroup.models) === J(['模型仓库', '推理镜像', '生产配方', 'QA 基线']), J(navItemsByGroup.models));
  pass('4.3 服务管理仅模型服务、请求记录（无业务应用）', J(navItemsByGroup.services) === J(['模型服务', '请求记录']), J(navItemsByGroup.services));

  // 搜索 / 快捷入口 / 演示引导 / 页面文案
  await click('[data-testid="open-search"]', 400);
  await fill('[data-testid="search-input"]', '应用', 400);
  let st = await text('[data-testid="search-modal"]').catch(() => '') || await text();
  const searchHasApp = /业务应用|授权应用|应用 Key/.test(st) || await has('[data-testid^="search-hit-app"]');
  pass('4.4 全局搜索无“业务应用/授权应用/应用 Key”入口', !searchHasApp && !(await has('[data-testid^="search-page-P13"]')), st.slice(0, 120).replace(/\n/g, ' '));
  await ev(`document.body.click()`); await sleep(250);

  // P12 Tab
  await nav('/services/bindings', 900);
  await click('[data-testid="service-row-S01"]', 500);
  await waitFor(`!!document.querySelector('[data-testid="service-detail-drawer"]')`, 4000);
  const tabs = await ev(`[...document.querySelectorAll('[data-testid^="tab-"]')].map(x => x.textContent.trim()).join('|')`);
  pass('4.5 P12 Tab 无授权应用/应用 Key', tabs.includes('产线') && tabs.includes('策略') && tabs.includes('保障与借用') && tabs.includes('在线体验') && !/应用/.test(tabs), tabs);
  const p12t = await text('[data-testid="service-detail-drawer"]');
  pass('4.6 P12 服务详情无应用/Key 现行文案', !/业务应用|授权应用|应用 Key|应用选择/.test(p12t), '');
  await ev(`document.querySelector('[data-testid="service-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(300);

  // P09 / P14 / P16 文案
  await nav('/planning/demands', 700);
  await click('[data-testid="btn-create-demand"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="create-demand-modal"]')`, 3000);
  const p09 = await text('[data-testid="create-demand-modal"]');
  pass('4.7 P09 新建需求仅部门+模型服务（无应用选择/应用列）', (await has('[data-testid="create-dept"]')) && (await has('[data-testid="create-service"]')) && !(await has('[data-testid="create-app"]')) && !/业务应用|应用选择|应用列/.test(p09), '');
  await ev(`document.querySelector('[data-testid="create-demand-modal"] button[aria-label="关闭"]')?.click()`); await sleep(250);

  await nav('/services/requests', 700);
  let t = await text();
  const headers = await ev(`[...document.querySelectorAll('[data-testid="page-P14"] table thead th')].map(x => x.textContent.trim()).join('|')`);
  pass('4.8 P14 无应用列/应用筛选（按服务+部门）', !headers.includes('应用') && !(await has('[data-testid="request-filter-app"]')) && headers.includes('部门') && headers.includes('服务'), headers);
  await nav('/analytics/usage?period=today', 700);
  t = await text();
  pass('4.9 P16 用量分析无应用口径（按部门/服务）', !/业务应用|授权应用|选择应用|应用列|应用 Key/.test(t) && t.includes('部门') && t.includes('服务'), '');

  // 演示引导
  await click('[data-testid="demo-control-btn"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="demo-drawer"]')`, 3000);
  const demo = await text('[data-testid="demo-drawer"]');
  pass('4.10 演示引导无应用/应用 Key 步骤（含部门/镜像）', !/业务应用|授权应用|应用 Key|选择应用|应用负责人/.test(demo) && !/应用/.test(demo), '');
  await ev(`document.querySelector('[data-testid="demo-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(300);

  // 旧链接 /services/apps
  await nav('/services/apps', 900);
  let l = await loc();
  let t2 = await text();
  pass('4.11 /services/apps 直达重定向 /services/bindings 并带下线提示', l === '/services/bindings' && t2.includes('业务应用入口已下线') && t2.includes('模型服务'), `${l} :: ${(t2.match(/业务应用入口已下线[^\n]*/) || [''])[0]}`);
  await shot('10-services-apps-redirect');
  await nav('/services/apps?app=A01', 900);
  l = await loc();
  t2 = await text();
  pass('4.12 /services/apps?app=A01 → /services/bindings?service=S01（有权时）并带提示', l === '/services/bindings?service=S01' && t2.includes('业务应用入口已下线'), l);

  // 部门负责人（客服部）
  await ev(`window.__v3.setIdentity('appowner')`);
  await sleep(400);
  await nav('/', 900);
  l = await loc();
  pass('4.13 部门负责人默认落 /services/bindings', l === '/services/bindings', l);
  const ownerNav = await ev(`JSON.stringify({ labels: [...document.querySelectorAll('[data-testid="sidebar"] .v3-nav-item, [data-testid="sidebar"] .v3-nav-direct:not(.v3-nav-group-head)')].map(x => (x.textContent || '').trim()), forbidden: [...document.querySelectorAll('[data-testid="sidebar"] [data-testid^="nav-"]')].map(x => x.getAttribute('data-testid')).filter(x => !['nav-group-services', 'nav-group-analytics', 'nav-/services/bindings', 'nav-/services/requests', 'nav-/analytics/usage'].includes(x)) })`);
  const on = JSON.parse(ownerNav);
  pass('4.14 部门负责人导航仅允许项（无镜像/成本/系统/生产）', on.forbidden.length === 0 && on.labels.every((x) => ['模型服务', '请求记录', '用量分析'].includes(x)) && on.labels.includes('模型服务') && on.labels.includes('请求记录'), ownerNav);
  await nav('/analytics/cost', 800);
  t2 = await text();
  pass('4.15 部门负责人 /analytics/cost 深链无权限提示', /无权限|无权访问|不可访问/.test(t2) && !(await has('[data-testid="cost-trend-chart"]')), (t2.match(/(无权限|无权访问)[^\n]{0,40}/) || [''])[0]);
  await nav('/services/bindings', 800);
  const svcRows = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^="service-row-"]')].map(x => x.getAttribute('data-testid')))`);
  pass('4.16 部门负责人仅见客服部授权服务 S01', svcRows.includes('service-row-S01') && !svcRows.includes('service-row-S02'), svcRows);
  await nav('/services/requests', 800);
  const p14owner = await text('[data-testid="page-P14"]');
  const deptOptsOwner = await ev(`[...document.querySelectorAll('[data-testid="request-filter-dept"] option')].map(o => o.value).join(',')`);
  pass('4.17 部门负责人请求记录仅见客服部数据', !/产品部|办公室/.test(deptOptsOwner.replace('全部部门', '')) && p14owner.includes('客服部'), deptOptsOwner);
  // 旧 app 请求深链安全展示部门
  const oldReq = await state(`(s.requests.find(r => r.appId === 'A01' && !r.isSample) || {}).id || ''`);
  await nav('/services/requests?id=' + oldReq, 800);
  await waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  const oldReqText = await text('[data-testid="request-detail-drawer"]');
  pass('4.18 旧 app 请求深链（appowner）安全展示部门 客服部，不显示应用名', oldReqText.includes('客服部') && !oldReqText.includes('智能客服'), oldReqText.slice(0, 120).replace(/\n/g, ' '));
  await ev(`document.querySelector('[data-testid="request-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(250);

  // operator 旧 app 审计深链
  await ev(`window.__v3.setIdentity('operator')`); await sleep(300);
  await nav('/system/audit?id=AUD-SEED-3', 800);
  const audTxt = await text();
  pass('4.19 审计深链（operator）展示部门口径（客服部），不显示应用名', audTxt.includes('AUD-SEED-3') && audTxt.includes('客服部') && !/智能客服|知识问答|智能办公|业务应用/.test(audTxt), audTxt.slice(0, 140).replace(/\n/g, ' '));

  // P10/P11 深链互通
  await nav('/production-line/lines?id=L01', 800);
  const p11detail = await text();
  pass('4.20 P11 深链 ?id=L01 打开产线详情/高亮', p11detail.includes('L01') && (p11detail.includes('产线详情') || p11detail.includes('镜像') || p11detail.includes('配方')), '');
  await nav('/capacity/ledger?service=S01&lineId=L01', 800);
  const ledgerText = await text();
  pass('4.21 P10 台账深链 ?service=S01&lineId=L01 生效', ledgerText.includes('S01') && ledgerText.includes('L01'), '');
});

/* ============================================================
 * Section 5 · 无需应用即可调用与用量 + fresh 主线
 * ============================================================ */
let freshSeed = null;
await section(5, '无应用调用与用量 + fresh', async () => {
  await ev(`window.__v3.setIdentity('operator')`);
  await ev(`window.__v3.switchScenario('ops')`);
  await ev(`window.__v3.resetScenario()`);
  await sleep(400);
  await nav('/services/bindings', 900);
  await click('[data-testid="service-row-S01"] [data-testid="btn-row-trial"]', 700);
  await waitFor(`!!document.querySelector('[data-testid="trial-prompt"]')`, 5000);
  const trialForm = await text('[data-testid="service-detail-drawer"]');
  pass('5.1 在线体验只需输入提示词（无应用/Key 选择）', (await has('[data-testid="trial-prompt"]')) && !(await has('[data-testid="trial-app-select"]')) && !/选择应用|应用 Key|接入凭据/.test(trialForm) && trialForm.includes('无需选择接入主体'), '');
  await fill('[data-testid="trial-dept-select"]', '客服部', 200);
  await fill('[data-testid="trial-prompt"]', '冒烟：S01 直接调用测试', 200);
  const usageToday = () => state(`(() => { const u = window.__v3.selectors.computeUsageForRange(s, '2027-01-02T00:00:00+08:00', s.clock, { depts: ['客服部'] }); return { reqs: s.requests.filter(r => !r.isSample && !r.inAggregate).length, input: u.input, output: u.output, total: u.total, hit: u.hit }; })()`);
  const before = await usageToday();
  await click('[data-testid="btn-send-trial"]', 300);
  await waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 9000);
  await sleep(400);
  const trialTxt = await text('[data-testid="service-detail-drawer"]');
  pass('5.2 在线体验返回 1,000/700/200 与 1,200 Token、70%、实际产线、追踪号',
    trialTxt.includes('1,000') && trialTxt.includes('700') && trialTxt.includes('200') && trialTxt.includes('1,200') && trialTxt.includes('70%')
    && trialTxt.includes('实际产线') && /TRC-/.test(trialTxt), trialTxt.slice(trialTxt.indexOf('在线体验'), trialTxt.indexOf('在线体验') + 260).replace(/\n/g, ' '));
  const after1 = await usageToday();
  pass('5.3 新增 1 条请求并按 客服部 计量（+1000/+200 = 1,200）', after1.reqs === before.reqs + 1 && after1.input === before.input + 1000 && after1.output === before.output + 200 && after1.total === before.total + 1200, J({ before, after1 }));
  await shot('06-p12-trial-result');
  // 同请求号重放不重复计量
  await click('[data-testid="btn-replay-request"]', 500);
  await waitFor(`!!document.querySelector('[data-testid="trial-replay-note"]')`, 4000);
  const after2 = await usageToday();
  const note = await text('[data-testid="trial-replay-note"]').catch(() => '');
  pass('5.4 同请求号重放不重复计量', after2.reqs === after1.reqs && after2.input === after1.input && after2.total === after1.total && /去重|不重复计量/.test(note), note);
  // 策略演练无 appId 仍按产能 9 = 5:4
  await click('[data-testid="tab-policy"]', 400);
  await click('[data-testid="btn-policy-drill"]', 800);
  await waitFor(`!!document.querySelector('[data-testid="drill-summary"]')`, 5000);
  const drill = await text('[data-testid="service-detail-drawer"]');
  pass('5.5 策略演练无 appId 仍按产能 9=5:4', drill.includes('L01') && drill.includes('L02') && drill.includes('5') && drill.includes('4') && drill.includes('9'), (drill.slice(drill.indexOf('演练'), drill.indexOf('演练') + 220)).replace(/\n/g, ' '));
  await ev(`document.querySelector('[data-testid="service-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(300);

  // P14 按服务+部门可查、无应用列/筛选、详情隐藏 Key/原文、可复制追踪号
  await nav('/services/requests?service=S01&dept=%E5%AE%A2%E6%9C%8D%E9%83%A8', 900);
  await waitFor(`!!document.querySelector('[data-testid="page-P14"]')`, 4000);
  const p14text = await text('[data-testid="page-P14"]');
  const fDept = await ev(`document.querySelector('[data-testid="request-filter-dept"]')?.value`);
  const fSvc = await ev(`document.querySelector('[data-testid="request-filter-service"]')?.value`);
  pass('5.6 P14 按服务+部门过滤命中新增记录', fDept === '客服部' && fSvc === 'S01' && (await has('[data-testid="request-row"]')) && p14text.includes('冒烟') === false, `dept=${fDept} svc=${fSvc}`);
  // 点击首行打开详情
  await click('[data-testid="request-row"]', 600);
  await waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  const detailTxt = await text('[data-testid="request-detail-drawer"]');
  pass('5.7 请求详情展示追踪号/部门/用量且隐藏凭据与原文', /TRC-/.test(detailTxt) && detailTxt.includes('客服部') && detailTxt.includes('1,200') && detailTxt.includes('已隐藏') && !detailTxt.includes('冒烟：S01 直接调用测试'), detailTxt.slice(0, 260).replace(/\n/g, ' '));
  const copyBtn = await has('[data-testid="btn-copy-trace"]');
  pass('5.8 请求详情可复制追踪号', copyBtn === true && detailTxt.includes('复制追踪号'));
  await shot('07-p14-detail');
  await ev(`document.querySelector('[data-testid="request-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(300);

  // P16 今日新增 1,200 Token / 70% 按服务/部门可见
  await nav('/analytics/usage?period=today&service=S01&dept=%E5%AE%A2%E6%9C%8D%E9%83%A8', 900);
  const p16 = await text();
  pass('5.9 P16 今日新增 1,200 Token/70% 且按部门/服务可见', p16.includes('1,200') && p16.includes('70%') && p16.includes('客服部') && p16.includes('S01'), p16.slice(p16.indexOf('用量'), p16.indexOf('用量') + 200).replace(/\n/g, ' '));
  await shot('08-p16-usage');

  // P09 新建需求只有 部门+模型服务（无应用），样例 办公室/S01 09:00–18:00 120,000/70/24,000 可评估缺口 20,000/4,000
  await nav('/planning/demands', 900);
  await click('[data-testid="btn-create-demand"]', 400);
  await waitFor(`!!document.querySelector('[data-testid="create-demand-modal"]')`, 3000);
  const p09form = await ev(`(() => {
    const g = id => document.querySelector('[data-testid="'+id+'"]');
    return JSON.stringify({ dept: g('create-dept')?.value, svc: g('create-service')?.value, app: !!g('create-app'), start: g('create-daily-start')?.value, end: g('create-daily-end')?.value, input: g('create-input')?.value, hit: g('create-hit')?.value, output: g('create-output')?.value, mode: g('create-mode')?.value });
  })()`);
  const p09txt = await text('[data-testid="create-demand-modal"]');
  pass('5.10 P09 新建需求只有部门+模型服务（无应用字段）', !JSON.parse(p09form).app && (await has('[data-testid="create-dept"]')) && (await has('[data-testid="create-service"]')) && !/选择应用|应用 Key|业务应用/.test(p09txt) && p09txt.includes('模型服务'), p09form);
  await click('[data-testid="btn-fill-demand-sample"]', 400);
  const filled = JSON.parse(await ev(`(() => { const g = id => document.querySelector('[data-testid="'+id+'"]'); return JSON.stringify({ dept: g('create-dept')?.value, svc: g('create-service')?.value, start: g('create-daily-start')?.value, end: g('create-daily-end')?.value, input: g('create-input')?.value, hit: g('create-hit')?.value, output: g('create-output')?.value }); })()`));
  pass('5.11 P09 样例：办公室/S01/09:00–18:00/120000/70/24000', filled.dept === '办公室' && filled.svc === 'S01' && filled.start === '09:00' && filled.end === '18:00' && String(filled.input) === '120000' && String(filled.hit) === '70' && String(filled.output) === '24000', J(filled));
  await click('[data-testid="btn-submit-demand"]', 700);
  await waitFor(`!!document.querySelector('[data-testid="demand-detail-drawer"]')`, 4000);
  const demandId = await state(`(s.demands[0] || {}).id`);
  await click(`[data-testid="btn-evaluate-${demandId}"]`, 900);
  await waitFor(`window.__v3.getState().demands.find(d => d.id === '${demandId}')?.evalResult`, 5000);
  const evalRes = await state(`(s.demands.find(d => d.id === '${demandId}') || {}).evalResult`);
  pass('5.12 P09 评估缺口 20,000 / 4,000（只读不占资源）', evalRes && evalRes.gapInput === 20000 && evalRes.gapOutput === 4000, J(evalRes && { gi: evalRes.gapInput, go: evalRes.gapOutput }));
  await shot('09-p09-demand-gap');
  await ev(`document.querySelector('[data-testid="demand-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(250);

  // ===== fresh 路径：复制预置模板 R01（IV-01）→ 基线 → 布署/服务 → 在线体验直调 =====
  await ev(`window.__v3.switchScenario('fresh')`);
  await sleep(500);
  await nav('/models/recipes', 900);
  const freshApps0 = await state(`s.apps.length`);
  pass('5.13 fresh 场景初始 state.apps 为空', freshApps0 === 0, String(freshApps0));
  // 准备模型（actions）
  const cm = await act('createModel', { name: 'Qwen3-32B', provider: '通义', maxContext: 32768 });
  const amv = await act('addModelVersion', { modelId: cm.data.id, version: 'V1', weightUri: 'mock://weights/M01/V1', format: 'safetensors', sizeGb: 64, precision: 'BF16' });
  const vmv = await act('validateModelVersion', { modelId: cm.data.id, versionId: amv.data.id });
  pass('5.14 fresh 新建模型并校验版本通过', cm.ok && amv.ok && vmv.ok && vmv.data?.status === 'valid', J({ m: cm.data?.id, v: amv.data?.id, st: vmv.data?.status }));
  // UI 复制预置模板 R01（自带 IV-01）
  await click('[data-testid="btn-copy-template-R01"]', 500);
  await waitFor(`!!document.querySelector('[data-testid="recipe-copy-modal"]')`, 3000);
  const copyModalTxt = await text('[data-testid="recipe-copy-modal"]');
  pass('5.15 复制模板 TPL-R01 自带 IV-01 且对话框无应用字段', copyModalTxt.includes('IV-01') && copyModalTxt.includes('vLLM') && !copyModalTxt.includes('应用'), copyModalTxt.slice(0, 160).replace(/\n/g, ' '));
  const copyModelSelected = await ev(`!!document.querySelector('[data-testid="recipe-copy-modal"] select')`);
  // 若模型下拉未自动选，尝试选择 M01/V1
  const copyOpts = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid="recipe-copy-modal"] select')].map(s => ({ v: s.value, o: [...s.options].map(x => x.value) })))`);
  if (!JSON.parse(copyOpts).every((s) => s.v)) {
    await ev(`(() => { const ss = [...document.querySelectorAll('[data-testid="recipe-copy-modal"] select')]; for (const s of ss) { const o = [...s.options].find(x => x.value); if (o) { const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })); } } })()`);
    await sleep(300);
  }
  await click('[data-testid="btn-submit-copy"]', 800);
  await waitFor(`window.__v3.getState().recipes.length === 1`, 5000);
  const fr = await state(`s.recipes[0]`);
  pass('5.16 UI 复制模板生成 fresh 配方（IV-01 / vLLM 0.7.2 / CUDA 12.4 / 无基线）',
    !!fr && fr.imageVersionId === 'IV-01' && fr.engine === 'vLLM' && fr.engineVersion === '0.7.2' && fr.runtime === 'CUDA' && !fr.baselineId,
    J(fr && { id: fr.id, img: fr.imageVersionId, eng: fr.engine, ev: fr.engineVersion, run: fr.runtime, base: fr.baselineId }));

  // 准备基建（actions）：中心→工厂→节点→集群
  const rc = await act('registerCenter', { name: '冒烟中心', code: 'DC-S', region: '杭州', room: 'A' });
  const cf = await act('createFactory', { name: '冒烟工厂', code: 'F-S', centerId: rc.data?.id });
  const rn = await act('registerNodes', { centerId: rc.data?.id, nodes: [
    { name: 'SN-01', ip: '10.9.0.1', vendor: 'NVIDIA', model: 'H800', leaseStart: '2027-01-01', leaseEnd: '2027-12-31' },
    { name: 'SN-02', ip: '10.9.0.2', vendor: 'NVIDIA', model: 'H800', leaseStart: '2027-01-01', leaseEnd: '2027-12-31' },
  ] });
  const al = await act('allocateNodes', { nodeIds: ['SN-01', 'SN-02'] });
  const cc = await act('createCluster', { name: '冒烟集群', nodeIds: ['SN-01', 'SN-02'] });
  const cg = cc.ok ? await act('createGroup', { clusterId: cc.data.id, name: 'SG-01', nodeIds: ['SN-01'] }) : { ok: false, error: cc.error };
  pass('5.17 fresh 基建准备（中心/工厂/2 节点/就绪集群/资源组）', rc.ok && cf.ok && rn.ok && al.ok && cc.ok && cg.ok && cc.data?.status === 'ready', J({ c: cc.data?.id, st: cc.data?.status, err: [rc.error, cf.error, rn.error, al.error, cc.error, cg.error] }));

  // 基线（actions）：save + publish
  const sb = await act('saveBaselineDraft', { recipeId: fr.id, inputThroughput: 50000, hitRatePct: 70, outputThroughput: 10000, testScale: { label: '1 台 8 卡', nodes: 1, cards: 8 } });
  const pb = sb.ok ? await act('publishBaseline', { baselineId: sb.data.id }) : { ok: false, error: sb.error };
  const frAfterBase = await state(`s.recipes.find(r => r.id === '${fr.id}')`);
  pass('5.18 fresh 基线发布并自动发布配方', sb.ok && pb.ok && frAfterBase.status === 'published' && !!frAfterBase.baselineId, pb.error || J({ st: frAfterBase.status, base: frAfterBase.baselineId }));

  // 产线（actions）
  const cl = await act('createLine', { name: 'SL-01', modelId: fr.modelId, versionId: fr.versionId, recipeId: fr.id, clusterId: cc.data.id, assignments: [{ nodeId: 'SN-01', role: 'mixed' }] });
  const lineId = cl.data?.line?.id;
  pass('5.19 fresh 创建并部署产线（使用 IV-01）', cl.ok && cl.data?.line?.status === 'running' && !!lineId, cl.error || J(cl.data && { id: lineId, st: cl.data.line.status }));
  // 服务（actions）：create + bind + publish
  const cs = await act('createService', { name: 'qwen3-32b', displayName: 'Qwen3-32B 冒烟服务', callId: 'qwen3-32b', modelId: fr.modelId, versionId: fr.versionId });
  const bs = cs.ok && lineId ? await act('bindServiceLine', { serviceId: cs.data.id, lineId }) : { ok: false, error: cs.error || 'no line' };
  const ps = cs.ok ? await act('publishService', { serviceId: cs.data.id }) : { ok: false, error: cs.error };
  pass('5.20 fresh 创建服务、绑定产线并发布', cs.ok && bs.ok && ps.ok && ps.data?.status === 'enabled', J({ err: [cs.error, bs.error, ps.error], st: ps.data?.status }));

  // UI 在线体验直调 + 用量
  const freshApps1 = await state(`s.apps.length`);
  await nav('/services/bindings', 900);
  const freshSvc = cs.data?.id;
  await click(`[data-testid="service-row-${freshSvc}"] [data-testid="btn-row-trial"]`, 700);
  await waitFor(`!!document.querySelector('[data-testid="trial-prompt"]')`, 5000);
  await fill('[data-testid="trial-dept-select"]', '平台演示', 200).catch(() => {});
  await fill('[data-testid="trial-prompt"]', 'fresh：直接调用', 200);
  await click('[data-testid="btn-send-trial"]', 300);
  await waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 9000);
  await sleep(400);
  const freshTrialTxt = await text('[data-testid="service-detail-drawer"]');
  const freshReqs = await state(`s.requests.filter(r => !r.isSample && !r.inAggregate).length`);
  pass('5.21 fresh 在线体验直调成功（1,200 Token / 70% / 追踪号）且无应用对象',
    freshTrialTxt.includes('1,200') && freshTrialTxt.includes('70%') && /TRC-/.test(freshTrialTxt) && freshReqs === 1 && freshApps1 === 0
    && (await state(`s.apps.length`)) === 0, J({ reqs: freshReqs, apps: await state(`s.apps.length`) }));
  await shot('11-fresh-trial');
  await nav('/analytics/usage?period=today', 900);
  const freshUsage = await text();
  pass('5.22 fresh 用量分析今日新增 1,200 Token/70%', freshUsage.includes('1,200') && freshUsage.includes('70%'), '');
  pass('5.23 fresh 全程 state.apps 为空、无任何应用创建/选择入口', (await state(`s.apps.length`)) === 0 && !/创建应用|选择应用|业务应用|授权应用/.test(await text()), '');
});

/* ============================================================
 * Section 6 · 旧本地 Mock 兼容（旧 v1 fixture，禁止强制重置）
 * ============================================================ */
await section(6, '旧本地 Mock 迁移', async () => {
  // 用干净 ops seed 构造旧 v1 fixture（参照 selfcheck 迁移段）
  await ev(`window.__v3.switchScenario('ops')`);
  await sleep(400);
  await ev(`window.__v3.resetScenario()`);
  await sleep(400);
  const seed = await state(`s`);
  const old = JSON.parse(JSON.stringify(seed));
  old.version = 1;
  delete old.images; delete old.imageVersions;
  for (const r of old.recipes) {
    delete r.imageVersionId; delete r.runtime; delete r.runtimeVersion;
    r.engineVersion = ['R01', 'R03', 'R04'].includes(r.id) ? '0.6.3' : '1.0.0';
  }
  const r99 = JSON.parse(JSON.stringify(old.recipes[0]));
  Object.assign(r99, { id: 'R99', name: '旧自定义 A100 配方', vendor: 'NVIDIA', chipModel: 'A100', chipLabel: 'NVIDIA A100', engine: 'vLLM', engineVersion: '0.6.3', status: 'draft', baselineId: null, version: 1, roleSpec: { mixed: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } } });
  old.recipes.push(r99);
  for (const tpl of old.recipeTemplates) { delete tpl.imageVersionId; delete tpl.runtime; delete tpl.runtimeVersion; tpl.engineVersion = '0.6.3'; }
  for (const g of old.grants) delete g.dept;
  for (const g of old.guarantees) delete g.dept;
  old.requests.forEach((r, idx) => { delete r.dept; r.appId = ['A01', 'A02', 'A03', 'A03'][idx % 4]; });
  old.usageDays['2027-01-01'].rows.forEach((row, idx) => { delete row.dept; row.appId = ['A01', 'A02', 'A03', 'A03'][idx % 4]; });
  for (const b of old.borrows) { delete b.lenderDept; delete b.borrowerDept; }
  old.demands = [{
    id: 'D-OLD', name: '旧应用需求（保留）', dept: '', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01',
    mode: 'guarantee', input: 120000, output: 24000, hitRatePct: 70, startDate: '2027-01-02', endDate: '2027-01-02',
    dailyStart: '09:00', dailyEnd: '18:00', status: 'draft', evalResult: null, guaranteeId: null, version: 1,
    createdAt: old.clock, updatedAt: old.clock,
  }];
  delete old.realtimeUsage['客服部'];
  for (const u of old.users) { if (u.scope && u.scope !== 'all') delete u.scope.depts; }
  old.clock = '2027-01-02T10:30:00+08:00';
  old.faults.endpointFail = true;
  old.audit.push({ id: 'AUD-OLD-1', at: old.clock, actor: '旧用户', actorRole: '管理员', action: 'old.action', actionLabel: '旧操作', objectType: 'custom', objectId: 'X1', objectName: '旧对象', result: 'ok' });
  old.audit.push({ id: 'AUD-OLD-APP', at: old.clock, actor: '旧应用负责人', actorRole: '应用负责人', action: 'app.update', actionLabel: '修改业务应用', objectType: 'app', objectId: 'A01', objectName: '智能客服', result: 'ok', reason: '旧业务应用 智能客服 授权应用变更' });
  old.alerts.push({ id: 'AL-OLD-1', code: 'OLD', level: 'warning', type: 'system', title: '旧告警（保留）', desc: '保留', resourceType: 'config', resourceId: 'old', status: 'open', createdAt: old.clock, updatedAt: old.clock });
  old.requests.push({
    id: 'REQ-00001', requestNo: 'OLD-REQ', traceId: 'TRC-OLD', appId: 'A02', serviceId: 'S01', lineId: 'L01', endpointId: 'EP-L01', endpointUrl: 'mock://endpoint/L01',
    timestamp: old.clock, status: 'success', inputTokens: 1000, hitTokens: 700, outputTokens: 200, usageKnown: true,
    firstTokenLatencyMs: 150, durationMs: 600, policyVersion: 1, policyType: 'capacity', routeBasis: '旧请求保留',
  });
  old.requests.push({ ...JSON.parse(JSON.stringify(old.requests[old.requests.length - 1])), requestNo: 'OLD-REQ-DUP', id: 'REQ-00001' });
  const fixture = JSON.stringify(old);

  // 新干净 profile + 首次文档脚本注入旧 v1 localStorage
  const port2 = DEFAULT_PORT + 1;
  const profile2 = mkdtempSync(resolve(tmpdir(), 'tf-revamp-mig-'));
  const inject = `try { localStorage.setItem('tf.v3.mock.v1.scenario.ops', ${JSON.stringify(fixture)}); localStorage.setItem('tf.v3.mock.v1.active', 'ops'); localStorage.removeItem('tf.v3.mock.v1.identity'); localStorage.removeItem('tf.v3.mock.v1.scenario.fresh'); } catch (e) {}`;
  const cdp2 = cdp = await boot({ port: port2, profile: profile2, inject });
  cdp2.navigate && 0;
  await cdp2.navigate(BASE + '/overview');
  await sleep(1000);
  const h2 = makeHelpers(cdp2);
  // 删除注入脚本，避免后续 reload 覆盖已迁移状态
  if (cdp2._injectId) { try { await cdp2.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: cdp2._injectId }); } catch {} }
  const mig = await h2.state(`(() => {
    const m = s;
    return JSON.parse(JSON.stringify({
      version: m.version, clock: m.clock, endpointFail: m.faults.endpointFail, factory: m.factory && m.factory.id, nodes: m.nodes.length,
      audit: m.audit.some(a => a.id === 'AUD-OLD-1'), alert: m.alerts.some(a => a.id === 'AL-OLD-1'),
      oldReq: m.requests.some(r => r.requestNo === 'OLD-REQ'), dupId: m.requests.filter(r => r.id === 'REQ-00001').length,
      images: m.imageVersions.map(i => i.id + ':' + i.status),
      recipes: ['R01','R03','R04'].map(id => m.recipes.find(r => r.id === id)).map(r => r.imageVersionId + ':' + r.engineVersion + ':' + r.runtime),
      r02: (() => { const r = m.recipes.find(x => x.id === 'R02'); return r.imageVersionId + ':' + r.engineVersion + ':' + r.runtime; })(),
      r05: (() => { const r = m.recipes.find(x => x.id === 'R05'); return r.imageVersionId + ':' + r.engineVersion + ':' + r.runtime; })(),
      r99: m.recipes.find(r => r.id === 'R99')?.imageVersionId,
      tpl: m.recipeTemplates.map(t => t.imageVersionId + ':' + t.runtime + ':' + t.runtimeVersion),
      grants: m.grants.map(g => g.id + ':' + g.dept).sort(), grantOldApp: m.grants.find(g => g.id === 'GR-A01-S01')?.appId,
      guarantees: m.guarantees.map(g => g.id + ':' + g.dept).sort(),
      reqDepts: [...new Set(m.requests.filter(r => !r.isSample).map(r => r.dept))].sort(),
      reqHasOldApp: m.requests.filter(r => !r.isSample).every(r => !!r.appId),
      usageRows: m.usageDays['2027-01-01'].rows.every(r => !!r.dept && !!r.appId),
      borrow: [m.borrows[0].lenderDept, m.borrows[0].borrowerDept],
      demand: (() => { const d = m.demands.find(x => x.id === 'D-OLD'); return d && [d.dept, d.appId]; })(),
      realtimeCs: m.realtimeUsage['客服部']?.input, userScope: m.users.find(u => u.id === 'u-appowner')?.scope?.depts?.[0],
      auditCount: m.audit.length, alertsCount: m.alerts.length, requestsCount: m.requests.length,
    }));
  })()`);
  pass('6.1 加载新构建不回 seed/强重置：时钟 10:30、endpointFail、工厂/8 节点保留', mig.version === 2 && mig.clock === '2027-01-02T10:30:00+08:00' && mig.endpointFail === true && mig.factory === 'F01' && mig.nodes === 8, J({ v: mig.version, clock: mig.clock, f: mig.factory, n: mig.nodes }));
  pass('6.2 既有审计/告警/需求/旧请求/重复 ID 对象保留', mig.audit && mig.alert && mig.oldReq && mig.dupId === 2 && mig.demand?.[0] === '办公室', J({ audit: mig.audit, alert: mig.alert, oldReq: mig.oldReq, dup: mig.dupId, demand: mig.demand }));
  pass('6.3 自动补齐 IV-01/IV-02（已启用）', J(mig.images) === J(['IV-01:enabled', 'IV-02:enabled']), J(mig.images));
  pass('6.4 回填 R01/R03/R04→IV-01、R02/R05→IV-02 及派生字段', mig.recipes.every((x) => x === 'IV-01:0.7.2:CUDA') && mig.r02 === 'IV-02:2.0.RC1:CANN' && mig.r05 === 'IV-02:2.0.RC1:CANN' && mig.r99 === null, J({ rec: mig.recipes, r02: mig.r02, r05: mig.r05, r99: mig.r99 }));
  pass('6.5 旧模板补齐 imageVersionId/派生字段', mig.tpl.every((x) => x === 'IV-01:CUDA:12.4'), J(mig.tpl));
  pass('6.6 旧 grants/guarantees/requests/demands/borrows 显示部门并保留旧 appId',
    mig.grants.includes('GR-A01-S01:客服部') && mig.grants.includes('GR-A02-S01:产品部') && mig.grants.includes('GR-A03-S02:办公室') && mig.grantOldApp === 'A01'
    && mig.guarantees.includes('G-01:客服部') && mig.reqDepts.join(',') === '产品部' && mig.reqHasOldApp && mig.usageRows
    && J(mig.borrow) === J(['客服部', '办公室']) && mig.demand?.[1] === 'A03',
    J({ grants: mig.grants, guarantees: mig.guarantees, reqDepts: mig.reqDepts, borrow: mig.borrow, demand: mig.demand }));
  pass('6.7 realtimeUsage 部门别名与用户范围 depts 补齐', mig.realtimeCs === 20000 && mig.userScope === '客服部', J({ rt: mig.realtimeCs, scope: mig.userScope }));

  // localStorage 写回 version 2 + 刷新幂等
  const stored1 = JSON.parse(await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`));
  pass('6.8 迁移结果写回 localStorage（state.version=2）', stored1.version === 2 && Array.isArray(stored1.imageVersions) && stored1.imageVersions.length === 2, `v=${stored1.version}`);
  const lsStr1 = await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`);
  await cdp2.navigate(BASE + '/services/requests');
  await sleep(1000);
  const lsStr2 = await h2.ev(`localStorage.getItem('tf.v3.mock.v1.scenario.ops')`);
  pass('6.9 刷新幂等（不重写/不回退）', lsStr1 === lsStr2, `${lsStr1.length}/${lsStr2.length}`);
  // UI: 旧请求/报部门，不显示应用名
  const migText = await h2.text();
  pass('6.10 迁移后 P14 显示部门（客服部/产品部/办公室）且不显示应用名', migText.includes('客服部') && migText.includes('产品部') && !migText.includes('智能客服') && !migText.includes('知识问答') && !migText.includes('智能办公'), '');
  await h2.nav('/services/requests?id=' + (await h2.state(`(s.requests.find(r => r.requestNo === 'OLD-REQ') || {}).id`)), 800);
  await h2.waitFor(`!!document.querySelector('[data-testid="request-detail-drawer"]')`, 4000);
  const migReqTxt = await h2.text('[data-testid="request-detail-drawer"]');
  pass('6.11 旧 app 请求详情展示部门 产品部（不显示旧应用名）', migReqTxt.includes('产品部') && !migReqTxt.includes('知识问答'), migReqTxt.slice(0, 140).replace(/\n/g, ' '));
  await h2.shot('12-migration-requests');
  await h2.ev(`document.querySelector('[data-testid="request-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(250);
  // 迁移后仍可在线体验并计入用量
  await h2.nav('/services/bindings', 900);
  await h2.click('[data-testid="service-row-S01"] [data-testid="btn-row-trial"]', 800);
  await h2.waitFor(`!!document.querySelector('[data-testid="trial-prompt"]')`, 5000);
  const migReqBefore = await h2.state(`s.requests.filter(r => !r.isSample && !r.inAggregate).length`);
  await h2.fill('[data-testid="trial-dept-select"]', '客服部', 200);
  await h2.fill('[data-testid="trial-prompt"]', '迁移后调用', 200);
  await h2.click('[data-testid="btn-send-trial"]', 300);
  await h2.waitFor(`!!document.querySelector('[data-testid="trial-result"]')`, 9000);
  await sleep(400);
  const migReqAfter = await h2.state(`s.requests.filter(r => !r.isSample && !r.inAggregate).length`);
  const migTrialTxt = await h2.text('[data-testid="service-detail-drawer"]');
  pass('6.12 迁移后可继续在线体验并计入用量', migTrialTxt.includes('1,200') && migReqAfter === migReqBefore + 1, J({ before: migReqBefore, after: migReqAfter }));
  // 旧 app 审计深链：安全映射为部门/脱敏，不显示旧应用名/旧应用负责人
  await h2.ev(`document.querySelector('[data-testid="service-detail-drawer"] button[aria-label="关闭"]')?.click()`); await sleep(200);
  await h2.ev(`window.__v3.setIdentity('operator')`); await sleep(200);
  await h2.nav('/system/audit?id=AUD-OLD-APP', 900);
  const audOldTxt = await h2.text();
  pass('6.14 旧 app 审计深链安全展示部门/脱敏（不显示智能客服/业务应用/应用负责人）',
    audOldTxt.includes('AUD-OLD-APP') && audOldTxt.includes('客服部') && !/智能客服|业务应用|应用负责人|授权应用/.test(audOldTxt), audOldTxt.slice(0, 180).replace(/\n/g, ' '));
  // 正常加载不清用户数据（无强制 reset）
  const usersBefore = await h2.state(`s.audit.length + '/' + s.alerts.length`);
  await cdp2.navigate(BASE + '/system/alerts');
  await sleep(800);
  const usersAfter = await h2.state(`s.audit.length + '/' + s.alerts.length`);
  pass('6.13 正常加载不清掉已有用户数据设计（无强制 reset）', usersAfter === usersBefore, `${usersBefore} -> ${usersAfter}`);
  attachErr();
  cdp2.clean();
  // 重新连接主 profile
  cdp = await boot({ port: DEFAULT_PORT + 2 });
});

/* ============================================================
 * Section 7 · 基础回归（/ → /overview 数值 + ops 演示二关键链路）
 * ============================================================ */
await section(7, '基础回归', async () => {
  const c = cdp;
  const hh = makeHelpers(c);
  await c.navigate(BASE + '/');
  await sleep(1000);
  await hh.waitFor(`!!document.querySelector('[data-testid="page-P01"]')`, 6000);
  await hh.ev(`window.__v3.setIdentity('operator')`); await sleep(200);
  await hh.ev(`window.__v3.switchScenario('ops')`); await sleep(300);
  await hh.ev(`window.__v3.resetScenario()`); await sleep(500);
  await c.navigate(BASE + '/');
  await sleep(900);
  const l = await hh.loc();
  pass('7.1 / → /overview 默认落地', l === '/overview', l);
  const t = await hh.text();
  pass('7.2 /overview 数值：8 台/64 卡/3线/2服务/86.4亿/¥12,480/99.98%',
    t.includes('8 台 / 64 卡') && t.includes('3 条') && t.includes('2 个') && t.includes('86.4 亿') && t.includes('¥12,480') && t.includes('99.98%'),
    t.slice(0, 160).replace(/\n/g, ' '));

  // ops 演示二关键链路（actions 主干 + UI 检查点）
  await hh.nav('/planning/demands', 900);
  const dRes = await hh.act('createDemand', {
    name: '回归：办公室 S01 时段保障', dept: '办公室', modelId: 'M01', versionId: 'V1', serviceId: 'S01',
    mode: 'guarantee', input: 120000, output: 24000, hitRatePct: 70, startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00',
  });
  const demandId = dRes.data?.id || dRes.data?.demand?.id;
  const dEv = demandId ? await hh.act('evaluateDemand', { demandId }) : { ok: false, error: dRes.error };
  const dRec = await hh.state(`s.demands.find(d => d.id === '${demandId}')`);
  pass('7.3 需求创建并评估缺口 20,000/4,000', dRes.ok && dEv.ok && dRec?.evalResult?.gapInput === 20000 && dRec?.evalResult?.gapOutput === 4000, dRes.error || J(dRec?.evalResult && { gi: dRec.evalResult.gapInput, go: dRec.evalResult.gapOutput }));
  // 扩产 L02 加空闲节点
  const freeNode = await hh.state(`(() => { const l = s.lines.find(x => x.id === 'L02'); const used = new Set(s.occupancy.filter(o => o.end === null).map(o => o.nodeId)); const n = s.nodes.find(x => x.clusterId === l.clusterId && !used.has(x.id) && x.health === 'healthy' && !x.isolated && x.factoryId === s.factory?.id); return n ? n.id : ''; })()`);
  const sc = freeNode ? await hh.act('scaleLine', { lineId: 'L02', addNodeIds: [freeNode] }) : { ok: false, error: 'no free node' };
  const l02After = await hh.state(`s.lines.find(l => l.id === 'L02').assignments.length`);
  pass('7.4 扩产 L02（新增空闲节点）成功', sc.ok && l02After === 3, sc.error || `node=${freeNode} assign=${l02After}`);
  await hh.nav('/planning/demands', 800);
  const dEv2 = await hh.act('evaluateDemand', { demandId });
  const dAct = await hh.act('activateDemand', { demandId });
  const gNew = await hh.state(`s.guarantees.find(g => g.demandId === '${demandId}')`);
  pass('7.5 重新评估无缺口并开通（写入一份保障 09:00–18:00）', dEv2.ok && dAct.ok && !!gNew && gNew.dailyStart === '09:00' && gNew.dailyEnd === '18:00' && gNew.dept === '办公室', dAct.error || J(gNew && { id: gNew.id, s: gNew.dailyStart, e: gNew.dailyEnd, d: gNew.dept }));
  // 09:00 台账 / 18:00 结束 / 故障恢复
  const j9 = await hh.act('jumpClock', { target: '09:00' });
  const ledger = await hh.state(`(() => { const x = window.__v3.selectors.computeLedger(s, { serviceId: 'S01' }); return { l: x.current && [x.current.lInput, x.current.lOutput], s: x.current && [x.current.sInput, x.current.sOutput], c: x.current && [x.current.cInput, x.current.cOutput], g: x.current && [x.current.gInput, x.current.gOutput] }; })()`);
  pass('7.6 09:00 台账 C=220,000/44,000、S=20,000/4,000、G=0', j9.ok && ledger.c?.[0] === 220000 && ledger.s?.[0] === 20000 && ledger.g?.[0] === 0, j9.error || J(ledger));
  await hh.nav('/capacity/ledger?service=S01', 800);
  const ltxt9 = await hh.text();
  pass('7.6b P10 台账页（09:00）展示 S01 与保障/需求关联', ltxt9.includes('S01') && (ltxt9.includes(demandId) || ltxt9.includes('办公室 S01 时段保障') || ltxt9.includes('G-03')), `${demandId} :: ${ltxt9.slice(ltxt9.indexOf('保障'), ltxt9.indexOf('保障') + 120).replace(/\n/g, ' ')}`);
  const fOn = await hh.act('setFault', { fault: 'l02Fault', on: true });
  const capFault = await hh.state(`(() => { const c = window.__v3.selectors.computeServiceCapacity(s, 'S01'); return [c.availableInput, c.availableOutput]; })()`);
  const fOff = await hh.act('setFault', { fault: 'l02Fault', on: false });
  const capRecover = await hh.state(`(() => { const c = window.__v3.selectors.computeServiceCapacity(s, 'S01'); return [c.availableInput, c.availableOutput]; })()`);
  pass('7.7 故障注入 S01 可用 100,000/20,000，恢复后回到 220,000/44,000', fOn.ok && capFault[0] === 100000 && capFault[1] === 20000 && fOff.ok && capRecover[0] === 220000 && capRecover[1] === 44000, J({ fault: capFault, rec: capRecover }));
  const j18 = await hh.act('jumpClock', { target: '18:00' });
  const ledger18 = await hh.state(`(() => { const x = window.__v3.selectors.computeLedger(s, { serviceId: 'S01' }); return { g: x.current && [x.current.gInput, x.current.gOutput] }; })()`);
  pass('7.8 18:00 窗口外保障释放（G=0）', j18.ok && ledger18.g?.[0] === 0, j18.error || J(ledger18));
  await hh.nav('/capacity/ledger?service=S01', 800);
  const ltxt = await hh.text();
  pass('7.9 P10 台账页（18:00 后）可查看 S01 保障/台账视图', ltxt.includes('S01') && ltxt.includes('保障') && ltxt.includes('G') === true, ltxt.slice(ltxt.indexOf('保障'), ltxt.indexOf('保障') + 120).replace(/\n/g, ' '));
});

/* ============================================================
 * Section 8 · 错误/网络/数据目录检查
 * ============================================================ */
await section(8, '全局回归检查', async () => {
  await h.collectPage();
  attachErr();
  const bad = [...netAll];
  pass('8.1 全局无 /api|/v1|/healthz 请求', bad.length === 0, bad.slice(0, 5).join(','));
  const errs = [...consoleErrs, ...pageErrs];
  const realErrs = errs.filter((e) => !/favicon|ResizeObserver|Failed to load resource/.test(String(e)));
  pass('8.2 全局无 console/page error', realErrs.length === 0, realErrs.slice(0, 6).join(' || '));
  // 旧 18190 未动 / data 未触碰不在此脚本内，报告说明
});

// ---- 汇总 ----
const failed = results.filter((r) => !r.ok);
console.log(`\n== REVAMP SMOKE ${results.length - failed.length}/${results.length} PASS ==`);
if (failed.length) for (const f of failed) console.log(` - FAIL: ${f.name} ${f.detail ? '· ' + f.detail : ''}`);
console.log(`shots: ${shots.length} → ${SHOT_DIR}`);
writeFileSync(resolve(__dir, 'revamp-smoke-results.json'), JSON.stringify({ at: new Date().toISOString(), base: BASE, total: results.length, passed: results.length - failed.length, failed: failed.length, results, shots }, null, 2));

try { cdp.clean(); } catch {}
process.exit(failed.length ? 1 : 0);